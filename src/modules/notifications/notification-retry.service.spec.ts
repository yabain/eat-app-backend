import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { NotificationDeliveryLogService, UNCONFIRMED_SEND_ERROR } from './notification-delivery-log.service';
import { NotificationRetryService } from './notification-retry.service';
import { NotificationsService } from './notifications.service';
import { sanitizeErrorMessage } from './notification-delivery.util';
import {
  NotificationChannel,
  NotificationDeliveryStatus,
} from '../../database/schemas/notification-delivery.schema';

const PHONE = '+237699123456';
const EMAIL = 'jean.dupont@example.com';
const HOUR = 60 * 60 * 1000;

type Row = Record<string, any>;

/** Filtre Mongo minimal : égalité (y compris ObjectId), $lt, $lte (suffisant pour le cron). */
function matches(row: Row, filter: Record<string, any>): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const value = row[key];
    if (condition instanceof Types.ObjectId) return String(value) === String(condition);
    if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
      return Object.entries(condition).every(([op, arg]) => {
        if (op === '$lt') return value !== undefined && value < (arg as any);
        if (op === '$lte') return value !== undefined && value <= (arg as any);
        throw new Error(`unsupported operator ${op}`);
      });
    }
    return value === condition;
  });
}

function applyUpdate(row: Row, update: Record<string, any>) {
  Object.assign(row, update.$set || {});
  for (const [key, delta] of Object.entries(update.$inc || {})) {
    row[key] = (row[key] || 0) + (delta as number);
  }
  row.updatedAt = new Date();
}

/** Faux modèle Mongoose en mémoire : les opérations sont atomiques (corps synchrone). */
class FakeDeliveryModel {
  rows: Row[] = [];

  create = jest.fn(async (doc: Row) => {
    const row = { _id: new Types.ObjectId(), createdAt: new Date(), updatedAt: new Date(), ...doc };
    this.rows.push(row);
    return row;
  });

  findOneAndUpdate = jest.fn(async (filter: Row, update: Row, options: Row = {}) => {
    const candidates = this.rows
      .filter((row) => matches(row, filter))
      .sort((a, b) => new Date(a.nextAttemptAt).getTime() - new Date(b.nextAttemptAt).getTime());
    const row = candidates[0];
    if (!row) return null;
    applyUpdate(row, update);
    return options.new ? { ...row } : row;
  });

  /** Respecte le filtre complet (_id + statut attendu), comme MongoDB. */
  updateOne = jest.fn(async (filter: Row, update: Row) => {
    const row = this.rows.find((r) => matches(r, filter));
    if (row) applyUpdate(row, update);
    return { matchedCount: row ? 1 : 0, modifiedCount: row ? 1 : 0 };
  });

  updateMany = jest.fn(async (filter: Row, update: Row) => {
    const matched = this.rows.filter((row) => matches(row, filter));
    matched.forEach((row) => applyUpdate(row, update));
    return { modifiedCount: matched.length };
  });

  seed(partial: Row = {}): Row {
    const row: Row = {
      _id: new Types.ObjectId(),
      channel: NotificationChannel.WHATSAPP,
      label: 'order_confirmed',
      recipient: PHONE,
      content: 'Votre commande est confirmée',
      status: NotificationDeliveryStatus.RETRY_SCHEDULED,
      attempts: 1,
      nextAttemptAt: new Date(Date.now() - 1000),
      createdAt: new Date(Date.now() - 11 * 60 * 1000),
      updatedAt: new Date(Date.now() - 11 * 60 * 1000),
      ...partial,
    };
    this.rows.push(row);
    return row;
  }
}

function buildCron(model: FakeDeliveryModel, options: { leaseAcquired?: boolean } = {}) {
  const cronLease = { acquire: jest.fn().mockResolvedValue(options.leaseAcquired ?? true) };
  const notifications = {
    deliverWhatsapp: jest.fn().mockResolvedValue(undefined),
    deliverEmail: jest.fn().mockResolvedValue(undefined),
    // Même sanitisation que NotificationsService.describeFailure (secrets + données personnelles masqués).
    describeFailure: jest.fn((error: unknown) => sanitizeErrorMessage(error, ['super-secret-pass'])),
  };
  const deliveryLog = new NotificationDeliveryLogService(model as any);
  const cron = new NotificationRetryService(
    cronLease as any,
    deliveryLog,
    notifications as unknown as NotificationsService,
  );
  return { cron, cronLease, notifications };
}

describe('NotificationRetryService — relance automatique unique', () => {
  let sleepSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    // Attentes de reprise d'écriture neutralisées ; leur durée est vérifiée explicitement.
    sleepSpy = jest.spyOn(NotificationDeliveryLogService.prototype as any, 'sleep').mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is scheduled every 5 minutes under the notifications.retryFailed name', () => {
    // Métadonnées posées par @Cron de @nestjs/schedule (SCHEDULE_CRON_OPTIONS / SCHEDULER_NAME).
    const handler = NotificationRetryService.prototype.retryFailedDeliveries;
    expect(Reflect.getMetadata('SCHEDULE_CRON_OPTIONS', handler)).toEqual(
      expect.objectContaining({ cronTime: '0 */5 * * * *', name: 'notifications.retryFailed' }),
    );
    expect(Reflect.getMetadata('SCHEDULER_NAME', handler)).toBe('notifications.retryFailed');
  });

  it('marks a successful retry as sent with sentAt and attempts 2', async () => {
    const model = new FakeDeliveryModel();
    const row = model.seed();
    const { cron, notifications } = buildCron(model);

    const summary = await cron.retryFailedDeliveries();

    expect(notifications.deliverWhatsapp).toHaveBeenCalledWith(PHONE, 'Votre commande est confirmée');
    expect(summary).toEqual({ attempted: 1, sent: 1, exhausted: 0, unconfirmed: 0 });
    expect(row.status).toBe(NotificationDeliveryStatus.SENT);
    expect(row.attempts).toBe(2);
    expect(row.sentAt).toBeInstanceOf(Date);
  });

  it('marks a failed retry as exhausted and never schedules another attempt', async () => {
    const model = new FakeDeliveryModel();
    const row = model.seed();
    const { cron, notifications } = buildCron(model);
    notifications.deliverWhatsapp.mockRejectedValueOnce(new Error(`WhatsApp down for ${PHONE}`));

    const summary = await cron.retryFailedDeliveries();

    expect(summary).toEqual({ attempted: 1, sent: 0, exhausted: 1, unconfirmed: 0 });
    expect(row.status).toBe(NotificationDeliveryStatus.EXHAUSTED);
    expect(row.attempts).toBe(2);
    expect(row.lastError).toContain('WhatsApp down');
    expect(row.lastError).not.toContain(PHONE);
    expect(model.rows.some((r) => r.status === NotificationDeliveryStatus.RETRY_SCHEDULED)).toBe(false);
  });

  it('retries the exhausted write when it fails once and still ends exhausted', async () => {
    const model = new FakeDeliveryModel();
    const row = model.seed();
    const { cron, notifications } = buildCron(model);
    notifications.deliverWhatsapp.mockRejectedValueOnce(new Error('gateway 500'));
    model.updateOne.mockRejectedValueOnce(new Error('MongoNetworkTimeoutError'));

    const summary = await cron.retryFailedDeliveries();

    expect(summary).toEqual({ attempted: 1, sent: 0, exhausted: 1, unconfirmed: 0 });
    expect(row.status).toBe(NotificationDeliveryStatus.EXHAUSTED);
    expect(sleepSpy).toHaveBeenCalledWith(200);
  });

  it('marks a retry as sent when the markSent write fails twice then succeeds, without resending', async () => {
    const model = new FakeDeliveryModel();
    const row = model.seed();
    const { cron, notifications } = buildCron(model);
    const dbError = new Error('MongoNetworkTimeoutError: connection timed out');
    model.updateOne.mockRejectedValueOnce(dbError).mockRejectedValueOnce(dbError);

    const summary = await cron.retryFailedDeliveries();
    await cron.retryFailedDeliveries();

    expect(notifications.deliverWhatsapp).toHaveBeenCalledTimes(1);
    expect(summary).toEqual({ attempted: 1, sent: 1, exhausted: 0, unconfirmed: 0 });
    expect(row.status).toBe(NotificationDeliveryStatus.SENT);
    expect(row.sentAt).toBeInstanceOf(Date);
    expect(model.updateOne).toHaveBeenCalledTimes(3);
    expect(sleepSpy.mock.calls).toEqual([[200], [1000]]);
    expect(model.updateOne).toHaveBeenLastCalledWith(
      { _id: row._id, status: NotificationDeliveryStatus.RETRYING },
      { $set: { status: NotificationDeliveryStatus.SENT, sentAt: expect.any(Date) } },
    );
  });

  it('marks a delivered retry as unconfirmed when every markSent attempt fails, never exhausted, never resent', async () => {
    const model = new FakeDeliveryModel();
    const row = model.seed();
    const { cron, notifications } = buildCron(model);
    const dbError = new Error('MongoNetworkTimeoutError');
    // 3 tentatives de SENT échouent ; la 4e écriture (UNCONFIRMED) réussit.
    model.updateOne.mockRejectedValueOnce(dbError).mockRejectedValueOnce(dbError).mockRejectedValueOnce(dbError);

    const summary = await cron.retryFailedDeliveries();
    const second = await cron.retryFailedDeliveries();
    const third = await cron.retryFailedDeliveries();

    expect(notifications.deliverWhatsapp).toHaveBeenCalledTimes(1);
    expect(summary).toEqual({ attempted: 1, sent: 0, exhausted: 0, unconfirmed: 1 });
    expect(second).toEqual({ attempted: 0, sent: 0, exhausted: 0, unconfirmed: 0 });
    expect(third).toEqual({ attempted: 0, sent: 0, exhausted: 0, unconfirmed: 0 });
    expect(row.status).toBe(NotificationDeliveryStatus.UNCONFIRMED);
    expect(row.lastError).toBe(UNCONFIRMED_SEND_ERROR);
    expect(row.sentAt).toBeInstanceOf(Date);
    expect(row.attempts).toBe(2);
    expect(model.rows.some((r) => r.status === NotificationDeliveryStatus.EXHAUSTED)).toBe(false);
    expect(model.rows.some((r) => r.status === NotificationDeliveryStatus.RETRY_SCHEDULED)).toBe(false);
  });

  it('leaves a delivered retry in retrying when even the unconfirmed write fails, then the sweep closes it without resending', async () => {
    const model = new FakeDeliveryModel();
    const row = model.seed();
    const { cron, notifications } = buildCron(model);
    model.updateOne.mockRejectedValue(new Error('MongoNetworkTimeoutError'));

    const summary = await cron.retryFailedDeliveries();
    expect(summary).toEqual({ attempted: 1, sent: 0, exhausted: 0, unconfirmed: 1 });
    expect(row.status).toBe(NotificationDeliveryStatus.RETRYING);

    // Le write de la DB revient ; le document est devenu périmé.
    model.updateOne.mockImplementation(async (filter: Row, update: Row) => {
      const target = model.rows.find((r) => matches(r, filter));
      if (target) applyUpdate(target, update);
      return { matchedCount: target ? 1 : 0, modifiedCount: target ? 1 : 0 };
    });
    row.updatedAt = new Date(Date.now() - 2 * HOUR);
    await cron.retryFailedDeliveries();

    expect(row.status).toBe(NotificationDeliveryStatus.UNCONFIRMED);
    expect(notifications.deliverWhatsapp).toHaveBeenCalledTimes(1);
  });

  it('does not resend a sent or exhausted message on later runs', async () => {
    const model = new FakeDeliveryModel();
    model.seed({ recipient: PHONE, content: 'ok-message' });
    model.seed({ recipient: '+237655000111', content: 'ko-message' });
    const { cron, notifications } = buildCron(model);
    notifications.deliverWhatsapp.mockImplementation(async (phone: string) => {
      if (phone === '+237655000111') throw new Error('gateway 500');
    });

    await cron.retryFailedDeliveries();
    expect(notifications.deliverWhatsapp).toHaveBeenCalledTimes(2);

    const second = await cron.retryFailedDeliveries();
    const third = await cron.retryFailedDeliveries();

    expect(second).toEqual({ attempted: 0, sent: 0, exhausted: 0, unconfirmed: 0 });
    expect(third).toEqual({ attempted: 0, sent: 0, exhausted: 0, unconfirmed: 0 });
    expect(notifications.deliverWhatsapp).toHaveBeenCalledTimes(2);
  });

  it('never picks up a sent or unconfirmed document again, even when old', async () => {
    const model = new FakeDeliveryModel();
    const sent = model.seed({
      status: NotificationDeliveryStatus.SENT,
      attempts: 2,
      sentAt: new Date(Date.now() - 3 * HOUR),
      updatedAt: new Date(Date.now() - 3 * HOUR),
      nextAttemptAt: new Date(Date.now() - 3 * HOUR),
    });
    const unconfirmed = model.seed({
      recipient: '+237655000111',
      status: NotificationDeliveryStatus.UNCONFIRMED,
      attempts: 2,
      lastError: UNCONFIRMED_SEND_ERROR,
      updatedAt: new Date(Date.now() - 3 * HOUR),
      nextAttemptAt: new Date(Date.now() - 3 * HOUR),
    });
    const { cron, notifications } = buildCron(model);

    const first = await cron.retryFailedDeliveries();
    const second = await cron.retryFailedDeliveries();

    expect(first).toEqual({ attempted: 0, sent: 0, exhausted: 0, unconfirmed: 0 });
    expect(second).toEqual({ attempted: 0, sent: 0, exhausted: 0, unconfirmed: 0 });
    expect(notifications.deliverWhatsapp).not.toHaveBeenCalled();
    expect(notifications.deliverEmail).not.toHaveBeenCalled();
    expect(sent.status).toBe(NotificationDeliveryStatus.SENT);
    expect(unconfirmed.status).toBe(NotificationDeliveryStatus.UNCONFIRMED);
    expect(model.updateMany).toHaveBeenCalled();
  });

  it('never claims a second automatic retry (attempts already at the limit)', async () => {
    const model = new FakeDeliveryModel();
    const row = model.seed({ attempts: 2 });
    const { cron, notifications } = buildCron(model);

    const summary = await cron.retryFailedDeliveries();

    expect(summary.attempted).toBe(0);
    expect(notifications.deliverWhatsapp).not.toHaveBeenCalled();
    expect(row.status).toBe(NotificationDeliveryStatus.RETRY_SCHEDULED);
  });

  it('retries email with the stored subject and html', async () => {
    const model = new FakeDeliveryModel();
    model.seed({
      channel: NotificationChannel.EMAIL,
      recipient: EMAIL,
      subject: 'Commande confirmée',
      content: '<p>Merci</p>',
    });
    const { cron, notifications } = buildCron(model);

    await cron.retryFailedDeliveries();

    expect(notifications.deliverEmail).toHaveBeenCalledWith(EMAIL, { subject: 'Commande confirmée', html: '<p>Merci</p>' });
  });

  it('skips documents whose nextAttemptAt is still in the future', async () => {
    const model = new FakeDeliveryModel();
    model.seed({ nextAttemptAt: new Date(Date.now() + 5 * 60 * 1000) });
    const { cron, notifications } = buildCron(model);

    const summary = await cron.retryFailedDeliveries();

    expect(summary.attempted).toBe(0);
    expect(notifications.deliverWhatsapp).not.toHaveBeenCalled();
  });

  it('processes at most 50 documents per run', async () => {
    const model = new FakeDeliveryModel();
    for (let i = 0; i < 60; i++) model.seed({ recipient: `+23769912${String(1000 + i)}` });
    const { cron, notifications } = buildCron(model);

    const summary = await cron.retryFailedDeliveries();

    expect(summary).toEqual({ attempted: 50, sent: 50, exhausted: 0, unconfirmed: 0 });
    expect(notifications.deliverWhatsapp).toHaveBeenCalledTimes(50);
    expect(model.rows.filter((r) => r.status === NotificationDeliveryStatus.RETRY_SCHEDULED)).toHaveLength(10);
  });

  it('does nothing when another instance holds the lease', async () => {
    const model = new FakeDeliveryModel();
    model.seed();
    const { cron, cronLease, notifications } = buildCron(model, { leaseAcquired: false });

    const summary = await cron.retryFailedDeliveries();

    expect(cronLease.acquire).toHaveBeenCalledWith('notifications.retryFailed', expect.any(Number));
    expect(summary.attempted).toBe(0);
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    expect(notifications.deliverWhatsapp).not.toHaveBeenCalled();
  });

  it('never resends a message when two instances run at the same time', async () => {
    const model = new FakeDeliveryModel();
    model.seed();
    const first = buildCron(model);
    const second = buildCron(model);

    const [a, b] = await Promise.all([
      first.cron.retryFailedDeliveries(),
      second.cron.retryFailedDeliveries(),
    ]);

    expect(a.attempted + b.attempted).toBe(1);
    expect(first.notifications.deliverWhatsapp.mock.calls.length + second.notifications.deliverWhatsapp.mock.calls.length).toBe(1);
  });

  it('closes a retry left in "retrying" by a crash as unconfirmed without resending it', async () => {
    const model = new FakeDeliveryModel();
    const stuck = model.seed({
      status: NotificationDeliveryStatus.RETRYING,
      attempts: 2,
      updatedAt: new Date(Date.now() - 2 * HOUR),
    });
    const { cron, notifications } = buildCron(model);

    await cron.retryFailedDeliveries();

    expect(stuck.status).toBe(NotificationDeliveryStatus.UNCONFIRMED);
    expect(stuck.lastError).toContain('Outcome unknown');
    expect(stuck.lastError).toContain('not resent');
    expect(model.rows.some((r) => r.status === NotificationDeliveryStatus.EXHAUSTED)).toBe(false);
    expect(notifications.deliverWhatsapp).not.toHaveBeenCalled();
  });

  it('keeps full phone numbers and emails out of the cron logs', async () => {
    const model = new FakeDeliveryModel();
    model.seed({ recipient: PHONE });
    const { cron, notifications } = buildCron(model);
    notifications.deliverWhatsapp.mockRejectedValueOnce(new Error(`cannot reach ${PHONE}`));

    await cron.retryFailedDeliveries();

    const logged = [
      ...(Logger.prototype.warn as jest.Mock).mock.calls,
      ...(Logger.prototype.log as jest.Mock).mock.calls,
    ].flat().join(' | ');
    expect(logged).not.toContain(PHONE);
    expect(logged).not.toContain('699123456');
  });

  it('keeps full phone numbers out of the logs when the unconfirmed write path logs', async () => {
    const model = new FakeDeliveryModel();
    model.seed({ recipient: PHONE });
    const { cron, notifications } = buildCron(model);
    model.updateOne.mockRejectedValue(new Error(`write failed for ${PHONE}`));

    await cron.retryFailedDeliveries();

    const logged = (Logger.prototype.warn as jest.Mock).mock.calls.flat().join(' | ');
    expect(logged).toContain('marked unconfirmed');
    expect(logged).not.toContain(PHONE);
    expect(logged).not.toContain('699123456');
    expect(notifications.deliverWhatsapp).toHaveBeenCalledTimes(1);
  });
});
