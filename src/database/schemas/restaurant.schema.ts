import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
export type RestaurantDocument = HydratedDocument<Restaurant>;

export interface AutoWithdrawalSettings {
  enabled: boolean;
  phone?: string;
  accountBankCode?: 'MTN' | 'ORANGEMONEY';
  updatedAt?: Date;
  updatedBy?: Types.ObjectId;
}

/**
 * Réglage d'une catégorie globale pour un restaurant donné.
 * Une catégorie absente de `Restaurant.categorySettings` reste visible et
 * suit l'ordre global de la catégorie.
 */
@Schema({ _id: false })
export class RestaurantCategorySetting {
  @Prop({ type: Types.ObjectId, ref: 'Category', required: true })
  categoryId: Types.ObjectId;

  @Prop({ default: true })
  isVisible: boolean;

  @Prop({ type: Number, default: 0, min: 0 })
  order: number;
}
export const RestaurantCategorySettingSchema = SchemaFactory.createForClass(RestaurantCategorySetting);

@Schema({ timestamps: true })
export class Restaurant {
  @Prop({ required: true }) name: string;
  @Prop({ required: true, unique: true }) slug: string;
  @Prop({ default: false }) top: boolean;
  @Prop({ type: Number, default: 9999, min: 0 }) order: number;
  @Prop() description?: string;
  @Prop() phone1?: string;
  @Prop() phone2?: string;
  @Prop() email?: string;
  @Prop() slogang?: string;
  @Prop() localisation?: string;
  @Prop() ouverture?: string;
  @Prop() logo?: string;
  @Prop() bannerImage?: string;
  @Prop() coverImage?: string;
  @Prop() phone?: string;
  @Prop({ enum: ['active', 'inactive'], default: 'active' }) status: 'active'|'inactive';
  @Prop({ type: Types.ObjectId, ref: 'User', default: null }) managerId?: Types.ObjectId;
  /**
   * Retrait automatique quotidien du solde restaurant (configuré par le
   * manager). Le cron ne déclenche que si le solde dépasse le minimum système.
   */
  @Prop({ type: Object, default: () => ({ enabled: false }) })
  autoWithdrawal?: AutoWithdrawalSettings;

  /**
   * Surcharges par restaurant des catégories globales (visibilité et ordre).
   * Vide = toutes les catégories actives restent visibles dans l'ordre global.
   */
  @Prop({ type: [RestaurantCategorySettingSchema], default: [] })
  categorySettings: RestaurantCategorySetting[];
}
export const RestaurantSchema = SchemaFactory.createForClass(Restaurant);
RestaurantSchema.index({ status: 1, order: 1, createdAt: -1 });
RestaurantSchema.index({ 'autoWithdrawal.enabled': 1, status: 1 });
