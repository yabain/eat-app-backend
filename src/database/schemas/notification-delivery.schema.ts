import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type NotificationDeliveryDocument = HydratedDocument<NotificationDelivery>;

export enum NotificationChannel {
  EMAIL = 'email',
  WHATSAPP = 'whatsapp',
}

/**
 * Cycle de vie d'une tentative de notification transactionnelle :
 * - SENT             : envoi réussi (1re tentative ou relance) et statut enregistré.
 * - RETRY_SCHEDULED  : 1re tentative en échec, relance automatique planifiée (nextAttemptAt).
 * - RETRYING         : relance réclamée par un tick du cron (attempts = 2). Tant que le résultat
 *                      n'est pas enregistré, le document reste RETRYING. Si le process tombe ou si
 *                      les écritures échouent, le cron le passe en UNCONFIRMED après un délai.
 * - EXHAUSTED        : la relance a échoué (l'envoi a bien été tenté et refusé). Terminal.
 * - UNCONFIRMED      : l'issue de l'envoi est incertaine (envoi réussi mais statut non enregistré,
 *                      ou relance interrompue sans résultat). Terminal ; jamais renvoyée.
 * - FAILED           : échec sans relance automatique (contenu sensible non conservé).
 */
export enum NotificationDeliveryStatus {
  SENT = 'sent',
  FAILED = 'failed',
  RETRY_SCHEDULED = 'retry_scheduled',
  RETRYING = 'retrying',
  EXHAUSTED = 'exhausted',
  UNCONFIRMED = 'unconfirmed',
}

@Schema({ timestamps: true, collection: 'notification_deliveries' })
export class NotificationDelivery {
  @Prop({ enum: Object.values(NotificationChannel), required: true })
  channel: NotificationChannel;

  @Prop({ required: true, trim: true })
  label: string;

  /** Stocké tel quel pour la relance ; toujours masqué dans les logs et l'API. */
  @Prop({ required: true })
  recipient: string;

  @Prop()
  subject?: string;

  /** Corps rendu (html pour l'email, texte pour WhatsApp), relancé à l'identique. */
  @Prop({ default: '' })
  content: string;

  @Prop({ enum: Object.values(NotificationDeliveryStatus), required: true })
  status: NotificationDeliveryStatus;

  @Prop({ default: 1, min: 1, max: 2 })
  attempts: number;

  /** Dernière erreur connue, tronquée à 500 caractères et sans secrets. */
  @Prop()
  lastError?: string;

  @Prop()
  nextAttemptAt?: Date;

  @Prop()
  sentAt?: Date;
}

export const NotificationDeliverySchema = SchemaFactory.createForClass(NotificationDelivery);
NotificationDeliverySchema.index({ status: 1, nextAttemptAt: 1 });
NotificationDeliverySchema.index({ createdAt: -1 });
NotificationDeliverySchema.index({ label: 1, createdAt: -1 });
