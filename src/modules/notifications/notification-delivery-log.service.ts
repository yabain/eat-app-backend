import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  NotificationChannel,
  NotificationDelivery,
  NotificationDeliveryDocument,
  NotificationDeliveryStatus,
} from '../../database/schemas/notification-delivery.schema';
import {
  NOTIFICATION_ERROR_MAX_LENGTH,
  NOTIFICATION_MAX_ATTEMPTS,
  maskPersonalData,
  maskRecipient,
} from './notification-delivery.util';

export type NewNotificationDelivery = {
  channel: NotificationChannel;
  label: string;
  recipient: string;
  subject?: string;
  content: string;
  status: NotificationDeliveryStatus;
  attempts: number;
  lastError?: string;
  nextAttemptAt?: Date;
  sentAt?: Date;
};

/** Envoi réussi au premier essai : le statut SENT est posé par le service, pas par l'appelant. */
export type DeliveredNotification = Omit<NewNotificationDelivery, 'status' | 'lastError' | 'nextAttemptAt'> & {
  sentAt: Date;
};

export type NotificationDeliveryFilters = {
  status?: NotificationDeliveryStatus;
  channel?: NotificationChannel;
  label?: string;
};

/** Erreur enregistrée quand le message a été remis mais que son statut n'a pas pu être écrit. */
export const UNCONFIRMED_SEND_ERROR = 'Envoi réussi mais statut non enregistré';
/** Erreur enregistrée par le cron pour une relance interrompue dont l'issue est inconnue. */
export const UNCONFIRMED_STALE_RETRY_ERROR =
  'Outcome unknown: retry interrupted before its result was recorded (process restart); not resent to avoid a duplicate';

/**
 * Persistance du journal des notifications transactionnelles.
 *
 * Toutes les écritures sont best-effort : un échec MongoDB est journalisé en
 * warn (sans contenu ni destinataire brut) et n'interrompt jamais l'envoi.
 * Les écritures qui suivent un envoi réussi sont bornées (3 tentatives) ; si
 * elles échouent toutes, le document passe en UNCONFIRMED, jamais en EXHAUSTED
 * ni en relance.
 */
@Injectable()
export class NotificationDeliveryLogService {
  /** Attentes entre deux tentatives d'écriture (3 tentatives au total). */
  static readonly WRITE_BACKOFF_MS = [200, 1000];

  private readonly logger = new Logger(NotificationDeliveryLogService.name);

  constructor(
    @InjectModel(NotificationDelivery.name)
    private readonly deliveryModel: Model<NotificationDeliveryDocument>,
  ) {}

  /**
   * Enregistre un échec (1re tentative) : RETRY_SCHEDULED ou FAILED. Une seule
   * tentative, car un doublon de ces lignes provoquerait un renvoi en trop.
   * Ne lève jamais d'exception.
   */
  async record(entry: NewNotificationDelivery): Promise<void> {
    try {
      await this.deliveryModel.create(this.toStorable(entry));
    } catch (error: any) {
      this.logger.warn(
        `Unable to record notification delivery "${entry.label}" (${entry.channel}) to ${maskRecipient(entry.recipient)}: ${maskPersonalData(String(error?.message || error))}`,
      );
    }
  }

  /**
   * Journalise un envoi réussi au premier essai (statut SENT, écriture bornée).
   * Si toutes les écritures échouent, tente une trace UNCONFIRMED. Ne lève jamais
   * et ne déclenche jamais de relance : le message a déjà été remis.
   */
  async recordDelivered(entry: DeliveredNotification): Promise<void> {
    const target = `notification delivery "${entry.label}" (${entry.channel}) to ${maskRecipient(entry.recipient)}`;
    const saved = await this.withWriteRetry(`record ${target}`, () =>
      this.deliveryModel.create(this.toStorable({ ...entry, status: NotificationDeliveryStatus.SENT, attempts: 1 })),
    );
    if (saved) return;

    await this.withWriteRetry(`record unconfirmed ${target}`, () =>
      this.deliveryModel.create(this.toStorable({
        ...entry,
        status: NotificationDeliveryStatus.UNCONFIRMED,
        attempts: 1,
        lastError: UNCONFIRMED_SEND_ERROR,
      })),
    );
  }

  /**
   * Réclame atomiquement la prochaine relance due : passe le document de
   * RETRY_SCHEDULED à RETRYING et incrémente attempts. Deux instances ne
   * peuvent donc jamais réclamer le même document.
   */
  async claimNextDueRetry(now: Date): Promise<NotificationDeliveryDocument | null> {
    return this.deliveryModel.findOneAndUpdate(
      {
        status: NotificationDeliveryStatus.RETRY_SCHEDULED,
        attempts: { $lt: NOTIFICATION_MAX_ATTEMPTS },
        nextAttemptAt: { $lte: now },
      },
      {
        $set: { status: NotificationDeliveryStatus.RETRYING },
        $inc: { attempts: 1 },
      },
      { sort: { nextAttemptAt: 1 }, new: true },
    );
  }

  /**
   * Issue d'une relance dont l'envoi a réussi : RETRYING -> SENT.
   * Si toutes les écritures échouent, tente RETRYING -> UNCONFIRMED (sentAt connu).
   * Retourne le statut visé. Si même cette dernière écriture échoue, le document
   * reste RETRYING et le cron le passera en UNCONFIRMED ; il n'est jamais renvoyé.
   * Ne lève jamais d'exception.
   */
  async markDelivered(id: Types.ObjectId, sentAt: Date): Promise<NotificationDeliveryStatus> {
    const sent = await this.updateWhileRetrying(id, {
      status: NotificationDeliveryStatus.SENT,
      sentAt,
    }, 'mark sent');
    if (sent) return NotificationDeliveryStatus.SENT;

    await this.updateWhileRetrying(id, {
      status: NotificationDeliveryStatus.UNCONFIRMED,
      sentAt,
      lastError: UNCONFIRMED_SEND_ERROR,
    }, 'mark unconfirmed');
    return NotificationDeliveryStatus.UNCONFIRMED;
  }

  /** Échec de la relance (envoi refusé) : RETRYING -> EXHAUSTED. Terminal. */
  async markExhausted(id: Types.ObjectId, lastError: string): Promise<void> {
    await this.updateWhileRetrying(id, {
      status: NotificationDeliveryStatus.EXHAUSTED,
      lastError: lastError.slice(0, NOTIFICATION_ERROR_MAX_LENGTH),
    }, 'mark exhausted');
  }

  /**
   * Un document resté en RETRYING depuis plus longtemps que `cutoff` indique
   * une relance interrompue (crash, ou écritures impossibles) : son issue est
   * inconnue. On le passe en UNCONFIRMED, sans le renvoyer.
   */
  async markStaleRetryingUnconfirmed(cutoff: Date): Promise<number> {
    try {
      const result = await this.deliveryModel.updateMany(
        { status: NotificationDeliveryStatus.RETRYING, updatedAt: { $lt: cutoff } },
        {
          $set: {
            status: NotificationDeliveryStatus.UNCONFIRMED,
            lastError: UNCONFIRMED_STALE_RETRY_ERROR.slice(0, NOTIFICATION_ERROR_MAX_LENGTH),
          },
        },
      );
      return result?.modifiedCount ?? 0;
    } catch (error: any) {
      this.logger.warn(`Unable to mark stale notification retries as unconfirmed: ${maskPersonalData(String(error?.message || error))}`);
      return 0;
    }
  }

  async list(filters: NotificationDeliveryFilters, page: number, limit: number) {
    const query: Record<string, unknown> = {};
    if (filters.status) query.status = filters.status;
    if (filters.channel) query.channel = filters.channel;
    if (filters.label) query.label = filters.label;

    const [docs, total] = await Promise.all([
      this.deliveryModel
        .find(query)
        .select('-content')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.deliveryModel.countDocuments(query),
    ]);

    return {
      items: docs.map((doc) => this.toAdminView(doc as any)),
      total,
      page,
      limit,
    };
  }

  async findDetail(id: string) {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid notification delivery id');
    }
    const doc = await this.deliveryModel.findById(id).lean();
    if (!doc) throw new NotFoundException('Notification delivery not found');
    return { ...this.toAdminView(doc as any), content: (doc as any).content ?? '' };
  }

  /**
   * Mise à jour conditionnée au statut RETRYING : une écriture rejouée après un
   * échec apparent ne peut donc jamais écraser un état ultérieur.
   */
  private updateWhileRetrying(id: Types.ObjectId, $set: Record<string, unknown>, action: string): Promise<boolean> {
    return this.withWriteRetry(`${action} for notification delivery ${id}`, () =>
      this.deliveryModel.updateOne(
        { _id: id, status: NotificationDeliveryStatus.RETRYING },
        { $set },
      ),
    );
  }

  /**
   * Exécute une écriture avec au plus 3 tentatives (attentes 200 ms puis 1 s).
   * Retourne true si l'écriture a été acquittée, false si toutes ont échoué.
   * Ne lève jamais d'exception.
   */
  private async withWriteRetry(action: string, operation: () => Promise<unknown>): Promise<boolean> {
    const backoff = NotificationDeliveryLogService.WRITE_BACKOFF_MS;
    const attempts = backoff.length + 1;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await operation();
        return true;
      } catch (error: any) {
        const reason = maskPersonalData(String(error?.message || error));
        if (attempt === attempts) {
          this.logger.warn(`Unable to ${action} after ${attempts} attempts: ${reason}`);
          return false;
        }
        this.logger.warn(`Unable to ${action} (attempt ${attempt}/${attempts}), retrying: ${reason}`);
        await this.sleep(backoff[attempt - 1]);
      }
    }
    return false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private toStorable(entry: NewNotificationDelivery): NewNotificationDelivery {
    return {
      ...entry,
      lastError: entry.lastError ? entry.lastError.slice(0, NOTIFICATION_ERROR_MAX_LENGTH) : undefined,
    };
  }

  /** Vue admin : destinataire masqué, jamais de contenu dans la liste. */
  private toAdminView(doc: Partial<NotificationDelivery> & { _id: Types.ObjectId; createdAt?: Date; updatedAt?: Date }) {
    return {
      id: String(doc._id),
      channel: doc.channel,
      label: doc.label,
      recipient: maskRecipient(doc.recipient),
      subject: doc.subject,
      status: doc.status,
      attempts: doc.attempts,
      lastError: doc.lastError,
      nextAttemptAt: doc.nextAttemptAt,
      sentAt: doc.sentAt,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }
}
