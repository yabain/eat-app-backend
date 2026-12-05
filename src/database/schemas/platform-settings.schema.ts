import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  DEFAULT_NIGHT_TARIFF_END_TIME,
  DEFAULT_NIGHT_TARIFF_START_TIME,
} from '../../common/utils/delivery-tariff.util';

export type PlatformSettingsDocument = HydratedDocument<PlatformSettings>;

@Schema({ _id: false })
export class PlatformContactSettings {
  @Prop({ default: '' }) supportPhone?: string;
  @Prop({ default: '' }) supportWhatsapp?: string;
  @Prop({ default: '' }) contactEmail?: string;
  @Prop({ default: '' }) slogan?: string;
}

export const PlatformContactSettingsSchema = SchemaFactory.createForClass(PlatformContactSettings);

@Schema({ timestamps: false })
export class PlatformSocialLink {
  _id?: Types.ObjectId;

  @Prop({ required: true, trim: true }) name: string;
  @Prop({ required: true, trim: true }) icon: string;
  @Prop({ required: true, trim: true }) url: string;
  @Prop({ default: true }) isActive: boolean;
  @Prop({ default: 0 }) order: number;
}

export const PlatformSocialLinkSchema = SchemaFactory.createForClass(PlatformSocialLink);

@Schema({ timestamps: true })
export class PlatformPartner {
  _id?: Types.ObjectId;

  @Prop({ required: true, trim: true }) name: string;
  @Prop({ required: true, trim: true }) logoUrl: string;
  @Prop({ default: '', trim: true }) websiteUrl?: string;
  @Prop({ default: true }) isActive: boolean;
  @Prop({ default: 0 }) order: number;
}

export const PlatformPartnerSchema = SchemaFactory.createForClass(PlatformPartner);

@Schema({ timestamps: true })
export class PlatformTestimonial {
  _id?: Types.ObjectId;

  @Prop({ required: true, trim: true }) name: string;
  @Prop({ default: '', trim: true }) profession?: string;
  @Prop({ default: '', trim: true }) photoUrl?: string;
  @Prop({ required: true, trim: true }) comment: string;
  @Prop({ default: 5, min: 1, max: 5 }) rating: number;
  @Prop({ default: true }) isActive: boolean;
  @Prop({ default: 0 }) order: number;
}

export const PlatformTestimonialSchema = SchemaFactory.createForClass(PlatformTestimonial);

@Schema({ _id: false })
export class PlatformOrderingSettings {
  @Prop({ default: 7, min: 0, max: 23 }) startHour: number;
  @Prop({ default: 24, min: 0, max: 24 }) endHour: number;
  @Prop({ default: 'Africa/Douala' }) timezone: string;
}

export const PlatformOrderingSettingsSchema = SchemaFactory.createForClass(PlatformOrderingSettings);

@Schema({ _id: false })
export class PlatformDeliverySettings {
  /** Début de la plage tarifaire de nuit, format HH:mm (fuseau `ordering.timezone`). */
  @Prop({ default: DEFAULT_NIGHT_TARIFF_START_TIME, trim: true }) nightStartTime: string;
  /** Fin de la plage tarifaire de nuit (exclue), format HH:mm. */
  @Prop({ default: DEFAULT_NIGHT_TARIFF_END_TIME, trim: true }) nightEndTime: string;
}

export const PlatformDeliverySettingsSchema = SchemaFactory.createForClass(PlatformDeliverySettings);

@Schema({ _id: false })
export class PlatformWhatsappGateway {
  @Prop({ default: '' }) url: string;
  @Prop({ default: '' }) encryptedPassword: string;
}

export const PlatformWhatsappGatewaySchema = SchemaFactory.createForClass(PlatformWhatsappGateway);

@Schema({ _id: false })
export class PlatformMerlinConfig {
  @Prop({ default: true }) enabled: boolean;
  @Prop({ default: true }) visible: boolean;
  @Prop({ default: '' }) logo: string;
  @Prop({ default: '' }) welcomeImage: string;
  @Prop({ default: '' }) openRouterApiKey: string;
  @Prop({ default: 0.7 }) temperature: number;
  @Prop({ type: String, enum: ['low', 'medium', 'high'], default: 'medium' }) reasoningLevel: string;
}

export const PlatformMerlinConfigSchema = SchemaFactory.createForClass(PlatformMerlinConfig);

@Schema({ timestamps: true })
export class PlatformSettings {
  @Prop({ unique: true, default: 'public' }) key: string;

  @Prop({ type: PlatformContactSettingsSchema, default: {} })
  contact: PlatformContactSettings;

  @Prop({ type: PlatformOrderingSettingsSchema, default: () => ({}) })
  ordering: PlatformOrderingSettings;

  @Prop({ type: PlatformDeliverySettingsSchema, default: () => ({}) })
  delivery: PlatformDeliverySettings;

  @Prop({ type: [PlatformSocialLinkSchema], default: [] })
  socialLinks: PlatformSocialLink[];

  @Prop({ type: [PlatformPartnerSchema], default: [] })
  partners: PlatformPartner[];

  @Prop({ type: [PlatformTestimonialSchema], default: [] })
  testimonials: PlatformTestimonial[];

  @Prop({ default: true })
  merlinEnabled: boolean;

  @Prop({ type: PlatformMerlinConfigSchema, default: () => ({}) })
  merlin: PlatformMerlinConfig;

  @Prop({ type: PlatformWhatsappGatewaySchema, default: () => ({}) })
  whatsappGateway: PlatformWhatsappGateway;
}

export const PlatformSettingsSchema = SchemaFactory.createForClass(PlatformSettings);
