import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLeaseService } from '../../common/cron-lease/cron-lease.service';
import {
  NotificationChannel,
  NotificationDeliveryDocument,
  NotificationDeliveryStatus,
} from '../../database/schemas/notification-delivery.schema';
import { NotificationDeliveryLogService } from './notification-delivery-log.service';
import { NotificationsService } from './notifications.service';
import { maskRecipient } from './notification-delivery.util';

export const NOTIFICATION_RETRY_CRON_NAME = 'notifications.retryFailed';

export type NotificationRetrySummary = {
  attempted: number;
  sent: number;
  exhausted: number;
  /** Envoyée, mais statut SENT non enregistré : issue incertaine, jamais renvoyée. */
  unconfirmed: number;
};

/**
 * Relance automatique, une seule fois, des notifications en échec.
 *
 * - Un document est réclamé atomiquement (RETRY_SCHEDULED -> RETRYING, attempts 2)
 *   avant tout envoi : deux instances ne renvoient jamais le même message.
 * - Envoi réussi -> SENT (écriture bornée) ; si le statut ne peut pas être écrit
 *   -> UNCONFIRMED. Un envoi réussi n'est jamais marqué EXHAUSTED.
 * - Envoi refusé -> EXHAUSTED (terminal, aucune nouvelle planification).
 * - Un RETRYING resté trop longtemps (crash, écritures impossibles) -> UNCONFIRMED, jamais renvoyé.
 * - Lot de 50 documents maximum par tick.
 */
@Injectable()
export class NotificationRetryService {
  static readonly BATCH_SIZE = 50;
  /** Lease strictement inférieur à l'intervalle de 5 min (cf. balances.backfill). */
  static readonly LEASE_TTL_MS = 4 * 60 * 1000;
  /** Un RETRYING plus ancien que ceci indique un crash pendant la relance. */
  static readonly STALE_RETRYING_MS = 30 * 60 * 1000;

  private readonly logger = new Logger(NotificationRetryService.name);
  private running = false;

  constructor(
    private readonly cronLease: CronLeaseService,
    private readonly deliveryLog: NotificationDeliveryLogService,
    private readonly notifications: NotificationsService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES, { name: NOTIFICATION_RETRY_CRON_NAME })
  async retryFailedDeliveries(): Promise<NotificationRetrySummary> {
    const summary: NotificationRetrySummary = { attempted: 0, sent: 0, exhausted: 0, unconfirmed: 0 };
    if (this.running) return summary;
    if (!(await this.cronLease.acquire(NOTIFICATION_RETRY_CRON_NAME, NotificationRetryService.LEASE_TTL_MS))) {
      return summary;
    }

    this.running = true;
    try {
      const staleCutoff = new Date(Date.now() - NotificationRetryService.STALE_RETRYING_MS);
      const closed = await this.deliveryLog.markStaleRetryingUnconfirmed(staleCutoff);
      if (closed > 0) {
        this.logger.warn(`Marked ${closed} stale notification retry(ies) as unconfirmed (not resent)`);
      }

      for (let i = 0; i < NotificationRetryService.BATCH_SIZE; i++) {
        const doc = await this.deliveryLog.claimNextDueRetry(new Date());
        if (!doc) break;
        summary.attempted++;
        await this.resendClaimed(doc, summary);
      }
    } finally {
      this.running = false;
    }

    if (summary.attempted > 0) {
      this.logger.log(`Notification retries: ${summary.attempted} attempted, ${summary.sent} sent, ${summary.exhausted} exhausted, ${summary.unconfirmed} unconfirmed`);
    }
    return summary;
  }

  private async resendClaimed(doc: NotificationDeliveryDocument, summary: NotificationRetrySummary) {
    const target = `"${doc.label}" via ${doc.channel} to ${maskRecipient(doc.recipient)}`;
    let error: string | null = null;
    try {
      if (doc.channel === NotificationChannel.EMAIL) {
        await this.notifications.deliverEmail(doc.recipient, { subject: doc.subject ?? '', html: doc.content });
      } else {
        await this.notifications.deliverWhatsapp(doc.recipient, doc.content);
      }
    } catch (failure) {
      error = this.notifications.describeFailure(failure);
    }

    if (error === null) {
      // Le message a été remis : quoi qu'il arrive à l'écriture, on ne marque jamais EXHAUSTED et on ne renvoie jamais.
      const outcome = await this.deliveryLog.markDelivered(doc._id, new Date());
      if (outcome === NotificationDeliveryStatus.SENT) {
        summary.sent++;
      } else {
        summary.unconfirmed++;
        this.logger.warn(`Notification retry ${target} was delivered but its status could not be recorded; marked unconfirmed (not resent)`);
      }
      return;
    }

    await this.deliveryLog.markExhausted(doc._id, error);
    summary.exhausted++;
    this.logger.warn(`Notification retry ${target} failed; marked exhausted: ${error}`);
  }
}
