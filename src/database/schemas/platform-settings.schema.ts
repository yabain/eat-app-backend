import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  DEFAULT_NIGHT_TARIFF_END_TIME,
  DEFAULT_NIGHT_TARIFF_START_TIME,
} from '../../common/utils/delivery-tariff.util';

/** Méthodes de paiement mobile money supportées. */
export type DirectChargeOperator = 'ORANGEMONEY' | 'MTN';

/** Configuration d'une méthode de paiement (actif pour encaissement/décaissement). */
@Schema({ _id: false })
export class PlatformPaymentMethodConfig {
  @Prop({ required: true, enum: ['ORANGEMONEY', 'MTN'] })
  method: DirectChargeOperator;

  @Prop({ default: true })
  activeEncaissement: boolean;

  @Prop({ default: true })
  activeDecaissement: boolean;

  @Prop({ default: 0 })
  order: number;
}

export const PlatformPaymentMethodConfigSchema = SchemaFactory.createForClass(PlatformPaymentMethodConfig);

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

/**
 * Bornes par défaut (XAF) des montants d'encaissement et de décaissement.
 * Utilisées tant que `payment.limits` n'est pas renseigné (aucune migration requise).
 */
export const DEFAULT_PAYMENT_LIMITS = {
  encaissementMin: 100,
  encaissementMax: 500000,
  decaissementMin: 100,
  decaissementMax: 150000,
} as const;

/** Bornes (XAF) des montants configurables : chaque valeur doit être un entier dans cet intervalle. */
export const PAYMENT_LIMIT_BOUNDS = { min: 1, max: 10000000 } as const;

@Schema({ _id: false })
export class PlatformPaymentLimits {
  @Prop({ default: DEFAULT_PAYMENT_LIMITS.encaissementMin, min: PAYMENT_LIMIT_BOUNDS.min, max: PAYMENT_LIMIT_BOUNDS.max })
  encaissementMin: number;

  @Prop({ default: DEFAULT_PAYMENT_LIMITS.encaissementMax, min: PAYMENT_LIMIT_BOUNDS.min, max: PAYMENT_LIMIT_BOUNDS.max })
  encaissementMax: number;

  @Prop({ default: DEFAULT_PAYMENT_LIMITS.decaissementMin, min: PAYMENT_LIMIT_BOUNDS.min, max: PAYMENT_LIMIT_BOUNDS.max })
  decaissementMin: number;

  @Prop({ default: DEFAULT_PAYMENT_LIMITS.decaissementMax, min: PAYMENT_LIMIT_BOUNDS.min, max: PAYMENT_LIMIT_BOUNDS.max })
  decaissementMax: number;
}

export const PlatformPaymentLimitsSchema = SchemaFactory.createForClass(PlatformPaymentLimits);

@Schema({ _id: false })
export class PlatformPaymentSettings {
  @Prop({ type: [PlatformPaymentMethodConfigSchema], default: [] })
  methods: PlatformPaymentMethodConfig[];

  /** Montants min/max (XAF) par sens de transaction. Voir `resolvePaymentLimits`. */
  @Prop({ type: PlatformPaymentLimitsSchema, default: () => ({}) })
  limits: PlatformPaymentLimits;
}

export const PlatformPaymentSettingsSchema = SchemaFactory.createForClass(PlatformPaymentSettings);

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

  @Prop({ type: PlatformPaymentSettingsSchema, default: () => ({}) })
  payment: PlatformPaymentSettings;
}

export const PlatformSettingsSchema = SchemaFactory.createForClass(PlatformSettings);
