import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import {
  NotificationDeliveryLogService,
  UNCONFIRMED_SEND_ERROR,
  UNCONFIRMED_STALE_RETRY_ERROR,
} from './notification-delivery-log.service';
import { NotificationChannel, NotificationDeliveryStatus } from '../../database/schemas/notification-delivery.schema';

describe('NotificationDeliveryLogService', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const entry = {
    channel: NotificationChannel.WHATSAPP,
    label: 'order_confirmed',
    recipient: '+237699123456',
    content: 'hello',
    status: NotificationDeliveryStatus.SENT,
    attempts: 1,
    sentAt: new Date(),
  };

  it('record() swallows database errors and logs them as warn without the raw recipient', async () => {
    const model = { create: jest.fn().mockRejectedValue(new Error('timeout for +237699123456')) };
    const service = new NotificationDeliveryLogService(model as any);

    await expect(service.record(entry)).resolves.toBeUndefined();

    const warnings = (Logger.prototype.warn as jest.Mock).mock.calls.flat().join(' ');
    expect(warnings).toContain('Unable to record notification delivery');
    expect(warnings).not.toContain('699123456');
  });

  it('list() returns masked recipients and never selects the content', async () => {
    const id = new Types.ObjectId();
    const select = jest.fn().mockReturnThis();
    const query: any = {
      select,
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([{ _id: id, ...entry, content: 'SECRET BODY' }]),
    };
    const model = {
      find: jest.fn().mockReturnValue(query),
      countDocuments: jest.fn().mockResolvedValue(1),
    };
    const service = new NotificationDeliveryLogService(model as any);

    const result = await service.list({ status: NotificationDeliveryStatus.EXHAUSTED }, 2, 10);

    expect(model.find).toHaveBeenCalledWith({ status: 'exhausted' });
    expect(select).toHaveBeenCalledWith('-content');
    expect(query.skip).toHaveBeenCalledWith(10);
    expect(query.limit).toHaveBeenCalledWith(10);
    expect(result.total).toBe(1);
    expect(result.items[0].recipient).not.toContain('699123456');
    expect(result.items[0].recipient.endsWith('56')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('SECRET BODY');
  });

  it('findDetail() rejects malformed ids and reports missing documents', async () => {
    const model = { findById: jest.fn() };
    const service = new NotificationDeliveryLogService(model as any);

    await expect(service.findDetail('not-an-id')).rejects.toBeInstanceOf(BadRequestException);
    expect(model.findById).not.toHaveBeenCalled();

    const id = new Types.ObjectId().toHexString();
    model.findById.mockReturnValue({ lean: jest.fn().mockResolvedValue(null) });
    await expect(service.findDetail(id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('findDetail() returns the content only in the detail view', async () => {
    const id = new Types.ObjectId();
    const model = {
      findById: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ _id: id, ...entry, content: 'Bonjour' }),
      }),
    };
    const service = new NotificationDeliveryLogService(model as any);

    const detail = await service.findDetail(id.toHexString());

    expect(detail.content).toBe('Bonjour');
    expect(detail.recipient).not.toContain('699123456');
  });
});

describe('NotificationDeliveryLogService — écritures bornées après un envoi réussi', () => {
  let sleepSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    sleepSpy = jest.spyOn(NotificationDeliveryLogService.prototype as any, 'sleep').mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const delivered = {
    channel: NotificationChannel.EMAIL,
    label: 'order_confirmed',
    recipient: 'jean.dupont@example.com',
    subject: 'Commande confirmée',
    content: '<p>ok</p>',
    attempts: 1,
    sentAt: new Date('2026-12-07T10:00:00Z'),
  };

  it('recordDelivered() stores SENT on the first try and makes no further write', async () => {
    const model = { create: jest.fn().mockResolvedValue({}) };
    const service = new NotificationDeliveryLogService(model as any);

    await service.recordDelivered(delivered);

    expect(model.create).toHaveBeenCalledTimes(1);
    expect(model.create).toHaveBeenCalledWith(expect.objectContaining({
      status: NotificationDeliveryStatus.SENT,
      attempts: 1,
      sentAt: delivered.sentAt,
    }));
    expect(model.create.mock.calls[0][0].nextAttemptAt).toBeUndefined();
    expect(sleepSpy).not.toHaveBeenCalled();
  });

  it('recordDelivered() retries the SENT insert twice then succeeds, without any retry_scheduled row', async () => {
    const model = { create: jest.fn() };
    const dbError = new Error('MongoServerSelectionError: connection timed out');
    model.create.mockRejectedValueOnce(dbError).mockRejectedValueOnce(dbError).mockResolvedValueOnce({});
    const service = new NotificationDeliveryLogService(model as any);

    await service.recordDelivered(delivered);

    expect(model.create).toHaveBeenCalledTimes(3);
    expect(sleepSpy.mock.calls).toEqual([[200], [1000]]);
    const statuses = model.create.mock.calls.map((call) => call[0].status);
    expect(statuses).toEqual([NotificationDeliveryStatus.SENT, NotificationDeliveryStatus.SENT, NotificationDeliveryStatus.SENT]);
    expect(statuses).not.toContain(NotificationDeliveryStatus.RETRY_SCHEDULED);
  });

  it('recordDelivered() falls back to an UNCONFIRMED row when every SENT insert fails, and never throws', async () => {
    const model = { create: jest.fn() };
    const dbError = new Error('MongoServerSelectionError');
    model.create
      .mockRejectedValueOnce(dbError)
      .mockRejectedValueOnce(dbError)
      .mockRejectedValueOnce(dbError)
      .mockResolvedValueOnce({});
    const service = new NotificationDeliveryLogService(model as any);

    await expect(service.recordDelivered(delivered)).resolves.toBeUndefined();

    expect(model.create).toHaveBeenCalledTimes(4);
    const fallback = model.create.mock.calls[3][0];
    expect(fallback.status).toBe(NotificationDeliveryStatus.UNCONFIRMED);
    expect(fallback.lastError).toBe(UNCONFIRMED_SEND_ERROR);
    expect(fallback.sentAt).toBe(delivered.sentAt);
    expect(model.create.mock.calls.map((call) => call[0].status)).not.toContain(NotificationDeliveryStatus.RETRY_SCHEDULED);
  });

  it('record() (failure path) stays single-attempt so a failed send is never duplicated into the retry queue', async () => {
    const model = { create: jest.fn().mockRejectedValue(new Error('timeout')) };
    const service = new NotificationDeliveryLogService(model as any);

    await service.record({ ...delivered, status: NotificationDeliveryStatus.RETRY_SCHEDULED, nextAttemptAt: new Date() });

    expect(model.create).toHaveBeenCalledTimes(1);
    expect(sleepSpy).not.toHaveBeenCalled();
  });

  it('markDelivered() filters on RETRYING and resolves SENT on the first try', async () => {
    const id = new Types.ObjectId();
    const model = { updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }) };
    const service = new NotificationDeliveryLogService(model as any);
    const sentAt = new Date();

    await expect(service.markDelivered(id, sentAt)).resolves.toBe(NotificationDeliveryStatus.SENT);

    expect(model.updateOne).toHaveBeenCalledTimes(1);
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: id, status: NotificationDeliveryStatus.RETRYING },
      { $set: { status: NotificationDeliveryStatus.SENT, sentAt } },
    );
  });

  it('markDelivered() resolves UNCONFIRMED with sentAt and a fixed lastError when every SENT write fails', async () => {
    const id = new Types.ObjectId();
    const model = { updateOne: jest.fn() };
    const dbError = new Error('MongoNetworkTimeoutError');
    model.updateOne
      .mockRejectedValueOnce(dbError)
      .mockRejectedValueOnce(dbError)
      .mockRejectedValueOnce(dbError)
      .mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });
    const service = new NotificationDeliveryLogService(model as any);
    const sentAt = new Date();

    await expect(service.markDelivered(id, sentAt)).resolves.toBe(NotificationDeliveryStatus.UNCONFIRMED);

    expect(model.updateOne).toHaveBeenCalledTimes(4);
    expect(model.updateOne.mock.calls[3]).toEqual([
      { _id: id, status: NotificationDeliveryStatus.RETRYING },
      { $set: { status: NotificationDeliveryStatus.UNCONFIRMED, sentAt, lastError: 'Envoi réussi mais statut non enregistré' } },
    ]);
    expect(JSON.stringify(model.updateOne.mock.calls)).not.toContain(NotificationDeliveryStatus.EXHAUSTED);
    expect(sleepSpy.mock.calls).toEqual([[200], [1000]]);
  });

  it('markExhausted() only moves a RETRYING document and truncates the error', async () => {
    const id = new Types.ObjectId();
    const model = { updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }) };
    const service = new NotificationDeliveryLogService(model as any);

    await service.markExhausted(id, 'x'.repeat(900));

    const [filter, update] = model.updateOne.mock.calls[0];
    expect(filter).toEqual({ _id: id, status: NotificationDeliveryStatus.RETRYING });
    expect(update.$set.status).toBe(NotificationDeliveryStatus.EXHAUSTED);
    expect(update.$set.lastError).toHaveLength(500);
  });

  it('markStaleRetryingUnconfirmed() targets only old RETRYING documents and sets UNCONFIRMED, never EXHAUSTED', async () => {
    const cutoff = new Date();
    const model = { updateMany: jest.fn().mockResolvedValue({ modifiedCount: 2 }) };
    const service = new NotificationDeliveryLogService(model as any);

    await expect(service.markStaleRetryingUnconfirmed(cutoff)).resolves.toBe(2);

    expect(model.updateMany).toHaveBeenCalledWith(
      { status: NotificationDeliveryStatus.RETRYING, updatedAt: { $lt: cutoff } },
      { $set: { status: NotificationDeliveryStatus.UNCONFIRMED, lastError: UNCONFIRMED_STALE_RETRY_ERROR } },
    );
    expect(UNCONFIRMED_STALE_RETRY_ERROR).toContain('Outcome unknown');
    expect(UNCONFIRMED_STALE_RETRY_ERROR).toContain('not resent');
  });

  it('list() accepts the unconfirmed status filter', async () => {
    const query: any = {
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    };
    const model = { find: jest.fn().mockReturnValue(query), countDocuments: jest.fn().mockResolvedValue(0) };
    const service = new NotificationDeliveryLogService(model as any);

    await service.list({ status: NotificationDeliveryStatus.UNCONFIRMED }, 1, 20);

    expect(model.find).toHaveBeenCalledWith({ status: 'unconfirmed' });
  });
});
