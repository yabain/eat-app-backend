import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
export type ChatUserDocument = HydratedDocument<ChatUser>;

export const CHAT_AVATAR_TTL_HOURS = 12;

/**
 * Avatar de chat (ChatUser) : identité qu'un client pose en scannant le QR de
 * la table. Persistée en base dès la création (le client ne fait que cacher).
 *
 * Expiration : les avatars non persistants expirent après 12 h. Il n'y a PAS
 * de TTL Mongo sur `expiresAt` : l'expiration est explicite — le cron
 * `purgeExpiredAvatars` supprime l'avatar ET ses messages et émet
 * `avatar:removed`. Les avatars persistants n'ont jamais `expiresAt`.
 *
 * Détachement : quand la position ou la table est supprimée, un avatar
 * PERSISTANT est détaché (positionId et tableId retirés, restaurantId et avatar
 * conservés) — d'où `positionId` / `tableId` optionnels en base.
 *
 * ⚠️ Pour `isPersistant: true`, le champ `expiresAt` doit rester ABSENT
 * (jamais posé à null explicitement).
 */
@Schema({ timestamps: true })
export class ChatUser {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Restaurant', required: true }) restaurantId: Types.ObjectId;
  /** Siège de l'avatar. Absent si l'avatar persistant a été détaché (siège supprimé). */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'TablePosition', required: false }) positionId?: Types.ObjectId;
  /** Table du siège scanné — dénormalisée depuis la position. Absente si détaché. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Table', required: false }) tableId?: Types.ObjectId;
  /** Pseudo public : alphanumérique strict (pas de ponctuation/emoji). */
  @Prop({ required: true, match: /^[a-zA-Z0-9]+$/ }) pseudo: string;
  @Prop({ required: true, enum: ['M', 'F'] }) sex: 'M' | 'F';
  /** Photo de l'avatar : URL absolue ou chemin public /uploads/... */
  @Prop({ required: true }) photoUrl: string;
  @Prop({ enum: ['online', 'offline'], default: 'online' }) status: 'online' | 'offline';
  @Prop({ type: Object, default: () => ({}) }) socialUrls: {
    web?: string;
    facebook?: string;
    snapchat?: string;
    instagram?: string;
    tiktok?: string;
    linkedin?: string;
  };
  @Prop({ default: false }) isVerified: boolean;
  /** Persistant = ne porte PAS de expiresAt (champ absent) → jamais expiré. */
  @Prop({ default: false }) isPersistant: boolean;
  /** User authentifié propriétaire de l'avatar (tracé à la création). */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', default: null }) userId?: Types.ObjectId | null;
  /** now + 12h pour les avatars non persistants. ABSENT si persistant. */
  @Prop() expiresAt?: Date;
}
export const ChatUserSchema = SchemaFactory.createForClass(ChatUser);
ChatUserSchema.index({ positionId: 1, status: 1 });
ChatUserSchema.index({ restaurantId: 1 });
ChatUserSchema.index({ tableId: 1 });
// Index SIMPLE (pas de TTL) : sert la requête du cron d'expiration. Un index
// TTL `expireAfterSeconds` existant en base est supprimé au boot par
// ChatService.ensureAvatarExpiryIndex().
ChatUserSchema.index({ expiresAt: 1 });
