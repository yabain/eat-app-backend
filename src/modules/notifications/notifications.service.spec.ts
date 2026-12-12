import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { NotificationsService } from './notifications.service';
import { NotificationDeliveryLogService } from './notification-delivery-log.service';
import {
  NotificationChannel,
  NotificationDeliveryStatus,
} from '../../database/schemas/notification-delivery.schema';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));
jest.mock('../whatsapp/whatsapp.service', () => ({ WhatsappService: class WhatsappService {} }));

const SMTP_ENV = {
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587',
  SMTP_USER: 'noreply@example.com',
  SMTP_PASS: 'super-secret-pass',
  FRONTEND_URL: 'https://app.example.com',
};

const EMAIL = 'jean.dupont@example.com';
const PHONE = '+237699123456';
const MINUTE = 60 * 1000;

const flush = () => new Promise((resolve) => setImmediate(resolve));

function buildHarness(env: Record<string, string | undefined> = SMTP_ENV) {
  const sendMail = jest.fn().mockResolvedValue({});
  (nodemailer.createTransport as jest.Mock).mockReturnValue({ sendMail });

  const sendText = jest.fn().mockResolvedValue({ sent: true });
  const model = { create: jest.fn().mockResolvedValue({}) };
  const deliveryLog = new NotificationDeliveryLogService(model as any);
  const configService = { get: jest.fn((key: string) => env[key]) };
  const service = new NotificationsService(configService as any, { sendText } as any, deliveryLog);

  return { service, sendMail, sendText, model, configService };
}

function recorded(model: { create: jest.Mock }) {
  return model.create.mock.calls.map((call) => call[0]);
}

describe('NotificationsService — journal et relance des notifications', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    // Attentes de reprise d'écriture neutralisées (200 ms / 1 s) ; leur durée est vérifiée explicitement.
    jest.spyOn(NotificationDeliveryLogService.prototype as any, 'sleep').mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('sendRestaurantOrderConfirmed paid=false : libellés « sur place », TOTAL et table/siège sur les deux canaux', async () => {
    const { service, sendMail, sendText, model } = buildHarness();

    await service.sendRestaurantOrderConfirmed(
      [{ email: EMAIL, phone: PHONE }],
      {
        orderId: 'order-1',
        orderNumber: 'ORD-TABLE-1',
        restaurantName: 'Chez Flambel',
        clientName: 'Jean Dupont',
        clientPhone: PHONE,
        tableLabel: 'Table 3',
        seatLabel: 'Siège 1',
        total: 2500,
        items: [{ name: 'Poulet DG', quantity: 2, subtotal: 2000 }],
        paid: false,
      },
    );
    await flush();

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText.mock.calls[0][1]).toContain('*Nouvelle commande sur place*');
    expect(sendText.mock.calls[0][1]).toContain(`Total: *${Number(2500).toLocaleString('fr-FR')} XAF*`);
    expect(sendText.mock.calls[0][1]).toContain('Table: _Table 3_');
    expect(sendText.mock.calls[0][1]).toContain('Siège: _Siège 1_');

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0].subject).toBe('Nouvelle commande sur place - ORD-TABLE-1');
    expect(model.create).toHaveBeenCalledTimes(2);
  });

  it('sendRestaurantOrderConfirmed sans paid : libellés payés conservés (rétrocompatibilité)', async () => {
    const { service, sendText } = buildHarness();

    await service.sendRestaurantOrderConfirmed(
      [{ email: EMAIL, phone: PHONE }],
      {
        orderId: 'order-2',
        orderNumber: 'ORD-2',
        restaurantName: 'Chez Flambel',
        total: 1000,
        items: [{ name: 'Poulet DG', quantity: 1, subtotal: 1000 }],
      },
    );
    await flush();

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText.mock.calls[0][1]).toContain('*Nouvelle commande payée*');
    expect(sendText.mock.calls[0][1]).not.toContain('*Nouvelle commande sur place*');
  });

  it('sendOnSiteOrderConfirmed : détail, table/siège et « servi d\'ici peu » sur les deux canaux', async () => {
    const { service, sendMail, sendText, model } = buildHarness();

    service.sendOnSiteOrderConfirmed(EMAIL, PHONE, {
      orderNumber: 'ORD-ONSITE-1',
      restaurantName: 'Chez Flambel',
      tableLabel: 'Table 3',
      seatLabel: 'Siège 1',
      total: 2500,
      items: [{ name: 'Poulet DG', quantity: 2, subtotal: 2000 }],
    });
    await flush();

    expect(sendText).toHaveBeenCalledTimes(1);
    const text = sendText.mock.calls[0][1];
    expect(text).toContain('*Commande confirmée*');
    expect(text).toContain('Table: _Table 3_');
    expect(text).toContain('Siège: _Siège 1_');
    expect(text).toContain('2 x Poulet DG');
    expect(text).toContain("Vous serez servi d'ici peu.");

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0].subject).toBe('Commande sur place confirmée - ORD-ONSITE-1');
    expect(sendMail.mock.calls[0][0].html).toContain('Vous serez servi d’ici peu.');

    const entries = recorded(model);
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.label === 'on_site_order_confirmed')).toBe(true);
    expect(entries.every((entry) => entry.status === NotificationDeliveryStatus.SENT)).toBe(true);
  });

  it('records one "sent" entry per channel on success and schedules no retry', async () => {
    const { service, sendMail, sendText, model } = buildHarness();

    await service.sendOrderConfirmed(EMAIL, PHONE, 'ORD-1');
    await flush();

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledTimes(1);
    const entries = recorded(model);
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(entry.status).toBe(NotificationDeliveryStatus.SENT);
      expect(entry.attempts).toBe(1);
      expect(entry.sentAt).toBeInstanceOf(Date);
      expect(entry.nextAttemptAt).toBeUndefined();
      expect(entry.label).toBe('order_confirmed');
    }
    expect(entries.map((e) => e.channel).sort()).toEqual([NotificationChannel.EMAIL, NotificationChannel.WHATSAPP]);
    expect(entries.find((e) => e.channel === NotificationChannel.EMAIL).recipient).toBe(EMAIL);
    expect(entries.find((e) => e.channel === NotificationChannel.EMAIL).content).toContain('<');
    expect(entries.some((e) => e.status === NotificationDeliveryStatus.RETRY_SCHEDULED)).toBe(false);
  });

  it('schedules a single retry ~10 minutes later when WhatsApp fails on the first attempt', async () => {
    const { service, sendText, model } = buildHarness();
    sendText.mockRejectedValueOnce(new Error('WhatsApp is not ready (current status: disconnected)'));

    const before = Date.now();
    await service.sendDelivered(EMAIL, PHONE, 'ORD-2');
    await flush();
    const after = Date.now();

    const whatsapp = recorded(model).find((e) => e.channel === NotificationChannel.WHATSAPP);
    expect(whatsapp.status).toBe(NotificationDeliveryStatus.RETRY_SCHEDULED);
    expect(whatsapp.attempts).toBe(1);
    expect(whatsapp.lastError).toBe('WhatsApp is not ready (current status: disconnected)');
    expect(whatsapp.content).toBeTruthy();
    expect(whatsapp.recipient).toBe(PHONE);
    const nextAt = new Date(whatsapp.nextAttemptAt).getTime();
    expect(nextAt).toBeGreaterThanOrEqual(before + 10 * MINUTE);
    expect(nextAt).toBeLessThanOrEqual(after + 10 * MINUTE);

    const email = recorded(model).find((e) => e.channel === NotificationChannel.EMAIL);
    expect(email.status).toBe(NotificationDeliveryStatus.SENT);
  });

  it('honours NOTIFICATION_RETRY_DELAY_MINUTES and never goes below 1 minute', async () => {
    const { service, sendText, model } = buildHarness({ ...SMTP_ENV, NOTIFICATION_RETRY_DELAY_MINUTES: '3' });
    sendText.mockRejectedValueOnce(new Error('down'));

    const before = Date.now();
    await service.sendDelivered(undefined, PHONE, 'ORD-3');
    await flush();

    const entry = recorded(model)[0];
    expect(new Date(entry.nextAttemptAt).getTime()).toBeGreaterThanOrEqual(before + 3 * MINUTE);
    expect(new Date(entry.nextAttemptAt).getTime()).toBeLessThan(before + 4 * MINUTE);
  });

  it('does not throw and still sends when writing the log fails', async () => {
    const { service, sendMail, sendText, model } = buildHarness();
    model.create.mockRejectedValue(new Error('MongoServerSelectionError: connection timed out'));

    await expect(service.sendOrderConfirmed(EMAIL, PHONE, 'ORD-4')).resolves.toBeUndefined();
    await flush();

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledTimes(1);
    // Par canal : 3 tentatives SENT puis 3 tentatives UNCONFIRMED (toutes en échec) ; jamais de RETRY_SCHEDULED.
    expect(model.create).toHaveBeenCalledTimes(12);
    expect(recorded(model).map((e) => e.status)).not.toContain(NotificationDeliveryStatus.RETRY_SCHEDULED);
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('Unable to record notification delivery'));
  });

  it('a successful first send whose SENT write fails twice is recorded as sent after a bounded retry, with no resend', async () => {
    const { service, sendMail, sendText, model } = buildHarness();
    const dbError = new Error('MongoNetworkTimeoutError: connection timed out');
    model.create.mockRejectedValueOnce(dbError).mockRejectedValueOnce(dbError);

    await service.sendDelivered(undefined, PHONE, 'ORD-7');
    await flush();

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendMail).not.toHaveBeenCalled();
    const entries = recorded(model);
    expect(entries).toHaveLength(3);
    expect(entries[2].status).toBe(NotificationDeliveryStatus.SENT);
    expect(entries.map((e) => e.status)).not.toContain(NotificationDeliveryStatus.RETRY_SCHEDULED);
  });

  it('a successful first send whose SENT write fails every time is journalised as unconfirmed, never retry_scheduled, never resent', async () => {
    const { service, sendText, model } = buildHarness();
    model.create.mockImplementation(async (doc: any) => {
      if (doc.status === NotificationDeliveryStatus.UNCONFIRMED) return doc;
      throw new Error('MongoNetworkTimeoutError');
    });

    await service.sendDelivered(undefined, PHONE, 'ORD-8');
    await flush();
    await flush();

    expect(sendText).toHaveBeenCalledTimes(1);
    const entries = recorded(model);
    expect(entries.map((e) => e.status)).toEqual([
      NotificationDeliveryStatus.SENT,
      NotificationDeliveryStatus.SENT,
      NotificationDeliveryStatus.SENT,
      NotificationDeliveryStatus.UNCONFIRMED,
    ]);
    expect(entries[3].lastError).toBe('Envoi réussi mais statut non enregistré');
    expect(entries[3].sentAt).toBeInstanceOf(Date);
    expect(entries.map((e) => e.status)).not.toContain(NotificationDeliveryStatus.RETRY_SCHEDULED);
    expect(entries.map((e) => e.status)).not.toContain(NotificationDeliveryStatus.EXHAUSTED);
  });

  it('a successful first send whose journal write fails everywhere does not reach the retry path', async () => {
    const { service, sendText, model } = buildHarness();
    model.create.mockRejectedValue(new Error('MongoNetworkTimeoutError'));

    await expect(service.sendDelivered(undefined, PHONE, 'ORD-9')).resolves.toBeUndefined();
    await flush();

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(model.create.mock.calls.map((call) => call[0].status)).not.toContain(NotificationDeliveryStatus.RETRY_SCHEDULED);
  });

  it('a failed first send is still journalised as retry_scheduled (single attempt, unchanged)', async () => {
    const { service, sendText, model } = buildHarness();
    sendText.mockRejectedValueOnce(new Error('WhatsApp is not ready'));

    await service.sendDelivered(undefined, PHONE, 'ORD-10');
    await flush();

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(recorded(model).map((e) => e.status)).toEqual([NotificationDeliveryStatus.RETRY_SCHEDULED]);
  });

  it('keeps the existing behaviour for a missing recipient: no log entry and no send', async () => {
    const { service, sendText, model } = buildHarness();

    await service.sendOrderConfirmed(EMAIL, undefined as any, 'ORD-5');
    await flush();

    expect(sendText).not.toHaveBeenCalled();
    expect(recorded(model).map((e) => e.channel)).toEqual([NotificationChannel.EMAIL]);
  });

  it('logs a retry_scheduled entry with "SMTP is not configured" when SMTP is missing', async () => {
    const { service, sendText, model, configService } = buildHarness({ FRONTEND_URL: 'https://app.example.com' });
    expect(configService.get('SMTP_HOST')).toBeUndefined();

    await service.sendAccountCreated(EMAIL, undefined, { firstName: 'Jean' });
    await flush();

    expect(nodemailer.createTransport).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
    const [entry] = recorded(model);
    expect(entry.channel).toBe(NotificationChannel.EMAIL);
    expect(entry.status).toBe(NotificationDeliveryStatus.RETRY_SCHEDULED);
    expect(entry.lastError).toBe('SMTP is not configured');
    expect(entry.nextAttemptAt).toBeInstanceOf(Date);
  });

  it('keeps the announcements path (sendRawHtml) unrecorded and unchanged', async () => {
    const { service, sendMail, model } = buildHarness();

    await service.sendRawHtml(EMAIL, 'Annonce', '<p>Bonjour</p>');
    await flush();

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: EMAIL, subject: 'Annonce' }));
    expect(model.create).not.toHaveBeenCalled();
  });

  it('keeps sendRawHtml throwing when SMTP is not configured or the send fails', async () => {
    const unconfigured = buildHarness({ FRONTEND_URL: 'https://app.example.com' });
    await expect(unconfigured.service.sendRawHtml(EMAIL, 'Annonce', '<p>x</p>'))
      .rejects.toThrow('SMTP is not configured');

    const failing = buildHarness();
    failing.sendMail.mockRejectedValueOnce(new Error('SMTP 421 try later'));
    await expect(failing.service.sendRawHtml(EMAIL, 'Annonce', '<p>x</p>'))
      .rejects.toThrow('SMTP 421 try later');
    expect(failing.model.create).not.toHaveBeenCalled();
  });

  it('never stores the content of a reset-password link and does not schedule its retry', async () => {
    const { service, sendText, model } = buildHarness();
    sendText.mockRejectedValueOnce(new Error('down'));

    service.sendResetPassword(undefined, PHONE, {
      resetLink: 'https://app.example.com/reset-password?token=SECRET-TOKEN-123',
      firstName: 'Jean',
    });
    await flush();

    const [entry] = recorded(model);
    expect(entry.label).toBe('reset_password');
    expect(entry.status).toBe(NotificationDeliveryStatus.FAILED);
    expect(entry.content).toBe('');
    expect(entry.nextAttemptAt).toBeUndefined();
    expect(JSON.stringify(model.create.mock.calls)).not.toContain('SECRET-TOKEN-123');
  });

  it('never logs or stores a full phone number or email address', async () => {
    const { service, sendText, sendMail, model } = buildHarness();
    sendText.mockRejectedValueOnce(new Error(`Unable to deliver to ${PHONE} for ${EMAIL}`));
    sendMail.mockRejectedValueOnce(new Error(`550 rejected ${EMAIL}`));

    await service.sendStatusChanged(EMAIL, PHONE, 'ORD-6', 'preparing');
    await flush();

    const logged = [
      ...(Logger.prototype.warn as jest.Mock).mock.calls,
      ...(Logger.prototype.log as jest.Mock).mock.calls,
    ].flat().join(' | ');
    expect(logged).toContain('Notification');
    for (const secret of ['699123456', 'jean.dupont', EMAIL, PHONE, 'super-secret-pass']) {
      expect(logged).not.toContain(secret);
    }
    const stored = JSON.stringify(model.create.mock.calls);
    expect(stored).not.toContain('699123456 for');
    expect(stored).not.toContain('super-secret-pass');
  });

  it('keeps the announcements service free of notification-journal code', () => {
    const source = readFileSync(
      join(__dirname, '..', 'announcements', 'announcements.service.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/NotificationDeliveryLogService|notification-delivery|deliveryLog|NotificationRetry/);
    expect(source).toContain('sendRawHtml(');
    expect(source).toContain('whatsappService.sendText(');
  });
});
