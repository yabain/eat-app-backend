import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  DEFAULT_PAYMENT_LIMITS,
  PAYMENT_LIMIT_BOUNDS,
  PlatformSettings,
  PlatformSettingsDocument,
} from '../../database/schemas/platform-settings.schema';
import {
  CreatePartnerDto,
  CreateTestimonialDto,
  UpdateMerlinConfigDto,
  UpdatePartnerDto,
  UpdatePlatformSettingsDto,
  UpdateTestimonialDto,
  UpdateWhatsappGatewayDto,
  PlatformPaymentMethodConfigDto,
} from './dto/platform-settings.dto';
import { currentHourInTz, isOrderingOpen } from '../../common/utils/ordering-window.util';
import {
  DEFAULT_NIGHT_TARIFF_END_MINUTES,
  DEFAULT_NIGHT_TARIFF_END_TIME,
  DEFAULT_NIGHT_TARIFF_START_MINUTES,
  DEFAULT_NIGHT_TARIFF_START_TIME,
  DELIVERY_TARIFF_TIMEZONE,
  NightTariffWindow,
  normalizeTimeOfDay,
  parseTimeToMinutes,
} from '../../common/utils/delivery-tariff.util';
import { CryptoService } from '../../common/crypto/crypto.service';

@Injectable()
export class PlatformSettingsService {
  private readonly settingsKey = 'public';

  constructor(
    @InjectModel(PlatformSettings.name) private readonly settingsModel: Model<PlatformSettingsDocument>,
    private readonly cryptoService: CryptoService,
  ) {}

  /**
   * Paramètres exposés sans authentification. `whatsappGateway` (URL interne et
   * mot de passe chiffré) n'en fait jamais partie : l'admin le lit via
   * GET /platform-settings/whatsapp-gateway.
   */
  async getPublicSettings() {
    const settings = await this.getOrCreateSettings();
    return this.toPublicPayload(settings);
  }

  /**
   * Vue admin : mêmes paramètres que la vue publique, plus l'état de la passerelle
   * WhatsApp sous forme non sensible (`{ url, hasPassword }`, sans le secret).
   */
  async getAdminSettings() {
    const settings = await this.getOrCreateSettings();
    return {
      ...this.toPublicPayload(settings),
      whatsappGateway: this.buildWhatsappGatewayResponse(settings),
    };
  }

  private toPublicPayload(settings: any) {
    const obj = settings.toObject() as any;
    delete obj.whatsappGateway;
    if (obj.merlin) {
      obj.merlin = {
        enabled: obj.merlin.enabled ?? true,
        visible: obj.merlin.visible ?? true,
        logo: obj.merlin.logo || '',
        welcomeImage: obj.merlin.welcomeImage || '',
        temperature: typeof obj.merlin.temperature === 'number' ? obj.merlin.temperature : 0.7,
        reasoningLevel: obj.merlin.reasoningLevel || 'medium',
      };
    }
    return this.sortSettings(obj);
  }

  async updateSettings(dto: UpdatePlatformSettingsDto) {
    const settings = await this.getOrCreateSettings();
    const set: Record<string, unknown> = {};

    if (dto.contact) {
      if (dto.contact.supportPhone !== undefined) {
        set['contact.supportPhone'] = dto.contact.supportPhone || '';
      }
      if (dto.contact.supportWhatsapp !== undefined) {
        set['contact.supportWhatsapp'] = dto.contact.supportWhatsapp || '';
      }
      if (dto.contact.contactEmail !== undefined) {
        set['contact.contactEmail'] = dto.contact.contactEmail.trim().toLowerCase();
      }
      if (dto.contact.slogan !== undefined) {
        set['contact.slogan'] = dto.contact.slogan.trim();
      }
    }

    if (dto.ordering) {
      if (dto.ordering.startHour !== undefined) {
        const startHour = Math.max(0, Math.min(23, Math.floor(Number(dto.ordering.startHour))));
        if (!Number.isFinite(startHour)) throw new BadRequestException('startHour must be a number between 0 and 23');
        set['ordering.startHour'] = startHour;
      }
      if (dto.ordering.endHour !== undefined) {
        const endHour = Math.max(0, Math.min(24, Math.floor(Number(dto.ordering.endHour))));
        if (!Number.isFinite(endHour)) throw new BadRequestException('endHour must be a number between 0 and 24');
        set['ordering.endHour'] = endHour;
      }
      if (dto.ordering.timezone !== undefined) {
        const tz = String(dto.ordering.timezone || '').trim() || 'Africa/Douala';
        set['ordering.timezone'] = tz;
      }
    }

    if (dto.delivery) {
      const current = ((settings.toObject() as any).delivery || {}) as {
        nightStartTime?: string;
        nightEndTime?: string;
      };

      let nightStartTime =
        normalizeTimeOfDay(current.nightStartTime) || DEFAULT_NIGHT_TARIFF_START_TIME;
      let nightEndTime =
        normalizeTimeOfDay(current.nightEndTime) || DEFAULT_NIGHT_TARIFF_END_TIME;

      if (dto.delivery.nightStartTime !== undefined) {
        const normalized = normalizeTimeOfDay(dto.delivery.nightStartTime);
        if (!normalized) {
          throw new BadRequestException('nightStartTime doit être au format HH:mm');
        }
        nightStartTime = normalized;
      }

      if (dto.delivery.nightEndTime !== undefined) {
        const normalized = normalizeTimeOfDay(dto.delivery.nightEndTime);
        if (!normalized) {
          throw new BadRequestException('nightEndTime doit être au format HH:mm');
        }
        nightEndTime = normalized;
      }

      if (nightStartTime === nightEndTime) {
        throw new BadRequestException(
          'nightStartTime et nightEndTime doivent être différents',
        );
      }

      // On écrit toujours les deux bornes pour garantir un sous-document complet
      // (utile si la plage n'existait pas encore sur un document historique).
      set['delivery.nightStartTime'] = nightStartTime;
      set['delivery.nightEndTime'] = nightEndTime;
    }

    if (dto.merlinEnabled !== undefined) {
      set.merlinEnabled = dto.merlinEnabled;
    }

    if (dto.payment) {
      if (dto.payment.methods !== undefined) {
        set['payment.methods'] = dto.payment.methods.map((m: PlatformPaymentMethodConfigDto, index: number) => ({
          method: m.method,
          activeEncaissement: m.activeEncaissement ?? true,
          activeDecaissement: m.activeDecaissement ?? true,
          order: m.order ?? index,
        }));
      }
      if (dto.payment.limits !== undefined) {
        // Fusion avec les valeurs stockées (ou par défaut) AVANT validation :
        // un PATCH partiel ne doit pas faire passer min > max par rapport à
        // l'autre borne déjà enregistrée.
        const currentLimits = resolvePaymentLimits((settings.toObject() as any).payment?.limits);
        set['payment.limits'] = mergePaymentLimits(currentLimits, dto.payment.limits);
      }
    }

    if (dto.socialLinks) {
      set.socialLinks = dto.socialLinks.map((link, index) => ({
        name: (link.name || '').trim(),
        icon: (link.icon || '').trim(),
        url: (link.url || '').trim(),
        isActive: link.isActive ?? true,
        order: link.order ?? index,
      }));
    }

    const updated = await this.settingsModel.findOneAndUpdate(
      { key: this.settingsKey },
      { $set: set },
      { new: true, runValidators: true },
    );
    if (!updated) throw new NotFoundException('Platform settings not found');
    return this.sortSettings(updated.toObject());
  }

  async addPartner(dto: CreatePartnerDto) {
    const settings = await this.getOrCreateSettings();
    settings.partners.push({
      _id: new Types.ObjectId(),
      name: dto.name,
      logoUrl: dto.logoUrl,
      websiteUrl: dto.websiteUrl || '',
      isActive: dto.isActive ?? true,
      order: dto.order ?? settings.partners.length,
    } as any);
    await settings.save();
    return this.sortSettings(settings.toObject());
  }

  async updatePartner(partnerId: string, dto: UpdatePartnerDto) {
    const settings = await this.getOrCreateSettings();
    const partner = settings.partners.find((item: any) => String(item._id) === String(partnerId)) as any;
    if (!partner) throw new NotFoundException('Partner not found');

    if (dto.name !== undefined) partner.name = dto.name;
    if (dto.logoUrl !== undefined) partner.logoUrl = dto.logoUrl;
    if (dto.websiteUrl !== undefined) partner.websiteUrl = dto.websiteUrl || '';
    if (dto.isActive !== undefined) partner.isActive = dto.isActive;
    if (dto.order !== undefined) partner.order = dto.order;

    await settings.save();
    return this.sortSettings(settings.toObject());
  }

  async deletePartner(partnerId: string) {
    const settings = await this.getOrCreateSettings();
    const initialLength = settings.partners.length;
    settings.partners = settings.partners.filter((item: any) => String(item._id) !== String(partnerId));
    if (settings.partners.length === initialLength) throw new NotFoundException('Partner not found');
    await settings.save();
    return this.sortSettings(settings.toObject());
  }

  async addTestimonial(dto: CreateTestimonialDto) {
    const settings = await this.getOrCreateSettings();
    settings.testimonials.push({
      _id: new Types.ObjectId(),
      name: dto.name,
      profession: dto.profession || '',
      photoUrl: dto.photoUrl || '',
      comment: dto.comment,
      rating: clampRating(dto.rating ?? 5),
      isActive: dto.isActive ?? true,
      order: dto.order ?? settings.testimonials.length,
    } as any);
    await settings.save();
    return this.sortSettings(settings.toObject());
  }

  async updateTestimonial(testimonialId: string, dto: UpdateTestimonialDto) {
    const settings = await this.getOrCreateSettings();
    const testimonial = settings.testimonials.find((item: any) => String(item._id) === String(testimonialId)) as any;
    if (!testimonial) throw new NotFoundException('Testimonial not found');

    if (dto.name !== undefined) testimonial.name = dto.name;
    if (dto.profession !== undefined) testimonial.profession = dto.profession || '';
    if (dto.photoUrl !== undefined) testimonial.photoUrl = dto.photoUrl || '';
    if (dto.comment !== undefined) testimonial.comment = dto.comment;
    if (dto.rating !== undefined) testimonial.rating = clampRating(dto.rating);
    if (dto.isActive !== undefined) testimonial.isActive = dto.isActive;
    if (dto.order !== undefined) testimonial.order = dto.order;

    await settings.save();
    return this.sortSettings(settings.toObject());
  }

  async deleteTestimonial(testimonialId: string) {
    const settings = await this.getOrCreateSettings();
    const initialLength = settings.testimonials.length;
    settings.testimonials = settings.testimonials.filter(
      (item: any) => String(item._id) !== String(testimonialId),
    );
    if (settings.testimonials.length === initialLength) throw new NotFoundException('Testimonial not found');
    await settings.save();
    return this.sortSettings(settings.toObject());
  }

  /**
   * Snapshot léger consommé par le frontend et par les vérifications backend
   * pour décider si on accepte une commande. Met en avant `isCurrentlyOpen`
   * calculé en temps réel à partir des heures configurées et du fuseau.
   */
  async getOrderingWindow() {
    const settings = await this.getOrCreateSettings();
    const ordering = (settings.toObject() as any).ordering || {};
    const startHour = clampHour(ordering.startHour, 7);
    const endHour = clampEnd(ordering.endHour, 24);
    const timezone = ordering.timezone || 'Africa/Douala';
    const now = new Date();
    return {
      startHour,
      endHour,
      timezone,
      isCurrentlyOpen: isOrderingOpen(startHour, endHour, timezone, now),
      currentHour: currentHourInTz(now, timezone),
      checkedAt: now.toISOString(),
    };
  }

  /**
   * Plage horaire de tarification de nuit des livraisons, issue des paramètres
   * plateforme (`delivery`). Le fuseau utilisé est celui des heures de service
   * (`ordering.timezone`) afin de garder une seule horloge de référence.
   */
  async getNightTariffWindow(): Promise<NightTariffWindow> {
    const settings = await this.getOrCreateSettings();
    const obj = settings.toObject() as any;
    const delivery = obj.delivery || {};
    return {
      startMinutes: parseTimeToMinutes(
        delivery.nightStartTime,
        DEFAULT_NIGHT_TARIFF_START_MINUTES,
      ),
      endMinutes: parseTimeToMinutes(
        delivery.nightEndTime,
        DEFAULT_NIGHT_TARIFF_END_MINUTES,
      ),
      timezone: obj.ordering?.timezone || DELIVERY_TARIFF_TIMEZONE,
    };
  }

  /**
   * Helper synchronisé pour les services backend qui doivent bloquer une
   * opération si on est hors période. Lance une BadRequestException dédiée.
   */
  async assertOrderingOpen(): Promise<void> {
    const window = await this.getOrderingWindow();
    if (!window.isCurrentlyOpen) {
      throw new BadRequestException(
        `Les commandes sont fermées en dehors des heures de service (${formatHourLabel(window.startHour)} - ${formatHourLabel(window.endHour)} ${window.timezone}).`,
      );
    }
  }

  /**
   * Méthodes actives pour l'encaissement (paiements clients). Une liste vide
   * signifie qu'aucune méthode n'est active : tout paiement direct est refusé.
   */
  async getActiveEncaissementMethods(): Promise<PaymentMethodCode[]> {
    const settings = await this.getOrCreateSettings();
    return resolvePaymentMethods((settings.toObject() as any).payment?.methods)
      .filter((m) => m.activeEncaissement)
      .map((m) => m.method);
  }

  /**
   * Méthodes actives pour le décaissement (retraits). Une liste vide signifie
   * qu'aucun retrait n'est possible.
   */
  async getActiveDecaissementMethods(): Promise<PaymentMethodCode[]> {
    const settings = await this.getOrCreateSettings();
    return resolvePaymentMethods((settings.toObject() as any).payment?.methods)
      .filter((m) => m.activeDecaissement)
      .map((m) => m.method);
  }

  /**
   * Bornes de montant (XAF) des encaissements et décaissements, avec les
   * valeurs par défaut pour tout champ absent. Lu par les services qui
   * contrôlent chaque transaction (commande, initiation de paiement, retrait).
   */
  async getPaymentLimits(): Promise<PaymentLimits> {
    const settings = await this.getOrCreateSettings();
    return resolvePaymentLimits((settings.toObject() as any).payment?.limits);
  }

  /**
   * Vérifie si une méthode est active pour l'encaissement.
   */
  async isMethodActiveForEncaissement(method: PaymentMethodCode): Promise<boolean> {
    const active = await this.getActiveEncaissementMethods();
    return active.includes(method);
  }

  /**
   * Vérifie si une méthode est active pour le décaissement.
   */
  async isMethodActiveForDecaissement(method: PaymentMethodCode): Promise<boolean> {
    const active = await this.getActiveDecaissementMethods();
    return active.includes(method);
  }

  async updateWhatsappGateway(dto: UpdateWhatsappGatewayDto) {
    await this.getOrCreateSettings();
    const set: Record<string, unknown> = {};

    if (dto.url !== undefined) {
      const url = String(dto.url || '').trim();
      if (url && !/^https?:\/\//i.test(url)) {
        throw new BadRequestException('WhatsApp gateway URL must start with http:// or https://');
      }
      set['whatsappGateway.url'] = url;
    }

    if (dto.password !== undefined) {
      const password = String(dto.password || '');
      if (!password) {
        throw new BadRequestException('WhatsApp gateway password is required');
      }
      set['whatsappGateway.encryptedPassword'] = this.cryptoService.encrypt(password);
    }

    const updated = await this.settingsModel.findOneAndUpdate(
      { key: this.settingsKey },
      { $set: set },
      { new: true, runValidators: true },
    );
    if (!updated) throw new NotFoundException('Platform settings not found');
    return this.buildWhatsappGatewayResponse(updated);
  }

  async getWhatsappGateway() {
    const settings = await this.getOrCreateSettings();
    return this.buildWhatsappGatewayResponse(settings);
  }

  /**
   * Retourne la config WhatsApp gateway depuis la DB, ou undefined si non configurée.
   * Utilisée par WhatsappService.
   */
  async getWhatsappGatewayFromDb(): Promise<{ url: string; decryptedPassword: string } | null> {
    const settings = await this.getOrCreateSettings();
    const gw = settings.whatsappGateway as { url?: string; encryptedPassword?: string } | undefined;
    if (!gw || !gw.url) return null;

    let decryptedPassword = '';
    if (gw.encryptedPassword) {
      try {
        decryptedPassword = this.cryptoService.decrypt(gw.encryptedPassword);
      } catch {
        // si jamais le déchiffrement échoue, on retourne une chaîne vide
      }
    }
    return { url: gw.url, decryptedPassword };
  }

  private buildWhatsappGatewayResponse(settings: any) {
    const gw = settings.whatsappGateway as { url?: string; encryptedPassword?: string } | undefined;
    return {
      url: gw?.url || '',
      hasPassword: !!gw?.encryptedPassword,
    };
  }

  // ── Merlin IA Config ──────────────────────────────────────────────────────

  async getMerlinConfig() {
    const settings = await this.getOrCreateSettings();
    const merlin = (settings.toObject() as any).merlin || {};
    return {
      enabled: merlin.enabled ?? true,
      visible: merlin.visible ?? true,
      logo: merlin.logo || '',
      welcomeImage: merlin.welcomeImage || '',
      openRouterApiKey: merlin.openRouterApiKey
        ? this.cryptoService.decrypt(merlin.openRouterApiKey)
        : '',
      temperature: typeof merlin.temperature === 'number' ? merlin.temperature : 0.7,
      reasoningLevel: merlin.reasoningLevel || 'medium',
    };
  }

  async updateMerlinConfig(dto: UpdateMerlinConfigDto) {
    await this.getOrCreateSettings();
    const set: Record<string, unknown> = {};

    if (dto.enabled !== undefined) set['merlin.enabled'] = dto.enabled;
    if (dto.visible !== undefined) set['merlin.visible'] = dto.visible;
    if (dto.logo !== undefined) set['merlin.logo'] = dto.logo || '';
    if (dto.welcomeImage !== undefined) set['merlin.welcomeImage'] = dto.welcomeImage || '';
    if (dto.temperature !== undefined) {
      const t = Math.max(0, Math.min(2, Number(dto.temperature)));
      if (Number.isFinite(t)) set['merlin.temperature'] = t;
    }
    if (dto.reasoningLevel !== undefined) {
      const rl = String(dto.reasoningLevel).trim().toLowerCase();
      set['merlin.reasoningLevel'] = (rl === 'low' || rl === 'high') ? rl : 'medium';
    }
    if (dto.openRouterApiKey !== undefined) {
      const raw = String(dto.openRouterApiKey || '').trim();
      set['merlin.openRouterApiKey'] = raw ? this.cryptoService.encrypt(raw) : '';
    }

    const updated = await this.settingsModel.findOneAndUpdate(
      { key: this.settingsKey },
      { $set: set },
      { new: true, runValidators: true },
    );
    if (!updated) throw new NotFoundException('Platform settings not found');

    const merlin = (updated.toObject() as any).merlin || {};
    return {
      enabled: merlin.enabled ?? true,
      visible: merlin.visible ?? true,
      logo: merlin.logo || '',
      welcomeImage: merlin.welcomeImage || '',
      openRouterApiKey: merlin.openRouterApiKey
        ? this.cryptoService.decrypt(merlin.openRouterApiKey)
        : '',
      temperature: typeof merlin.temperature === 'number' ? merlin.temperature : 0.7,
      reasoningLevel: merlin.reasoningLevel || 'medium',
    };
  }

  async getMerlinRuntimeConfig(): Promise<{
    enabled: boolean;
    visible: boolean;
    logo: string;
    welcomeImage: string;
    openRouterApiKey: string;
    temperature: number;
    reasoningLevel: 'low' | 'medium' | 'high';
  }> {
    const settings = await this.getOrCreateSettings();
    const merlin = (settings.toObject() as any).merlin || {};
    let apiKey = '';
    if (merlin.openRouterApiKey) {
      try {
        apiKey = this.cryptoService.decrypt(merlin.openRouterApiKey);
      } catch {}
    }
    return {
      enabled: merlin.enabled ?? true,
      visible: merlin.visible ?? true,
      logo: merlin.logo || '',
      welcomeImage: merlin.welcomeImage || '',
      openRouterApiKey: apiKey,
      temperature: typeof merlin.temperature === 'number' ? merlin.temperature : 0.7,
      reasoningLevel:
        merlin.reasoningLevel === 'low' || merlin.reasoningLevel === 'high'
          ? merlin.reasoningLevel
          : 'medium',
    };
  }

  private async getOrCreateSettings() {
    const existing = await this.settingsModel.findOne({ key: this.settingsKey });
    if (existing) return existing;

    return this.settingsModel.create({
      key: this.settingsKey,
      contact: {
        supportPhone: '',
        supportWhatsapp: '',
        contactEmail: '',
        slogan: '',
      },
      socialLinks: [
        { name: 'Facebook', icon: 'fa-brands fa-facebook-f', url: 'https://www.facebook.com/profile.php?id=61589331656629', isActive: true, order: 10 },
        { name: 'WhatsApp', icon: 'fa-brands fa-whatsapp', url: 'https://wa.me/237622478900', isActive: true, order: 20 },
        { name: 'LinkedIn', icon: 'fa-brands fa-linkedin', url: 'https://www.linkedin.com/company/eat-app-yabain', isActive: true, order: 30 },
        { name: 'Instagram', icon: 'fa-brands fa-instagram', url: '#', isActive: false, order: 40 },
      ],
      partners: [],
      merlin: { enabled: true, visible: true, logo: '', welcomeImage: '', openRouterApiKey: '', temperature: 0.7, reasoningLevel: 'medium' },
      whatsappGateway: { url: '', encryptedPassword: '' },
      payment: { methods: resolvePaymentMethods([]) },
    });
  }

  private sortSettings(settings: any) {
    const sortByOrder = (items: any[] = []) =>
      [...items].sort((a, b) => Number(a.order || 0) - Number(b.order || 0));

    return {
      ...settings,
      socialLinks: sortByOrder(settings.socialLinks),
      partners: sortByOrder(settings.partners),
      testimonials: sortByOrder(settings.testimonials),
      // Toujours la liste complète (ORANGEMONEY, MTN) : l'admin voit chaque méthode, même
      // sur un document créé avant l'introduction de ces paramètres.
      payment: {
        methods: resolvePaymentMethods(settings.payment?.methods),
        limits: resolvePaymentLimits(settings.payment?.limits),
      },
    };
  }
}

/** Méthodes de paiement mobile money pilotables depuis les paramètres plateforme. */
export const PAYMENT_METHOD_CODES = ['ORANGEMONEY', 'MTN'] as const;
export type PaymentMethodCode = (typeof PAYMENT_METHOD_CODES)[number];

export interface ResolvedPaymentMethod {
  method: PaymentMethodCode;
  activeEncaissement: boolean;
  activeDecaissement: boolean;
  order: number;
}

/**
 * Complète la configuration stockée : chaque méthode connue apparaît exactement
 * une fois, et une méthode absente du document est considérée active (encaissement
 * et décaissement). Garantit qu'une désactivation explicite reste bloquante, même
 * si toutes les méthodes sont désactivées.
 */
export function resolvePaymentMethods(stored: unknown): ResolvedPaymentMethod[] {
  const list: any[] = Array.isArray(stored) ? stored : [];
  return PAYMENT_METHOD_CODES.map((code, index) => {
    const found = list.find((m) => m?.method === code);
    return {
      method: code,
      activeEncaissement: found ? found.activeEncaissement !== false : true,
      activeDecaissement: found ? found.activeDecaissement !== false : true,
      order: found && Number.isFinite(Number(found.order)) ? Number(found.order) : index,
    };
  }).sort((a, b) => a.order - b.order);
}

/** Clés des bornes de montant, dans l'ordre d'affichage. */
const PAYMENT_LIMIT_KEYS = ['encaissementMin', 'encaissementMax', 'decaissementMin', 'decaissementMax'] as const;

/** Bornes de montant (XAF) : encaissement (paiements clients) et décaissement (retraits). */
export interface PaymentLimits {
  encaissementMin: number;
  encaissementMax: number;
  decaissementMin: number;
  decaissementMax: number;
}

/**
 * Complète les bornes stockées : chaque champ absent (ou non entier) prend sa
 * valeur par défaut, les valeurs valides sont conservées telles quelles. Permet
 * de lire un document historique sans migration.
 */
export function resolvePaymentLimits(stored: unknown): PaymentLimits {
  const source: Record<string, unknown> =
    stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const pick = (key: keyof PaymentLimits): number => {
    const value = source[key];
    return typeof value === 'number' && Number.isInteger(value) ? value : DEFAULT_PAYMENT_LIMITS[key];
  };
  return {
    encaissementMin: pick('encaissementMin'),
    encaissementMax: pick('encaissementMax'),
    decaissementMin: pick('decaissementMin'),
    decaissementMax: pick('decaissementMax'),
  };
}

/**
 * Applique un PATCH partiel sur les bornes courantes et valide le résultat :
 * entiers dans PAYMENT_LIMIT_BOUNDS, puis min <= max pour chaque sens.
 * Lève une BadRequestException (messages en français) sinon.
 */
export function mergePaymentLimits(
  current: PaymentLimits,
  patch: Partial<Record<keyof PaymentLimits, unknown>>,
): PaymentLimits {
  const next: PaymentLimits = { ...current };
  for (const key of PAYMENT_LIMIT_KEYS) {
    const value = patch[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value)) {
      throw new BadRequestException(`${key} doit être un nombre entier`);
    }
    const amount = value as number;
    if (amount < PAYMENT_LIMIT_BOUNDS.min || amount > PAYMENT_LIMIT_BOUNDS.max) {
      throw new BadRequestException(
        `${key} doit être compris entre ${PAYMENT_LIMIT_BOUNDS.min} et ${PAYMENT_LIMIT_BOUNDS.max} XAF`,
      );
    }
    next[key] = amount;
  }
  if (next.encaissementMin > next.encaissementMax) {
    throw new BadRequestException('encaissementMin doit être inférieur ou égal à encaissementMax');
  }
  if (next.decaissementMin > next.decaissementMax) {
    throw new BadRequestException('decaissementMin doit être inférieur ou égal à decaissementMax');
  }
  return next;
}

function clampRating(value: any): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 5;
  return Math.max(1, Math.min(5, Math.round(n)));
}

function clampHour(value: any, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(23, Math.floor(n)));
}

function clampEnd(value: any, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(24, Math.floor(n)));
}

function formatHourLabel(hour: number): string {
  const safe = Math.max(0, Math.min(24, Math.floor(Number(hour) || 0)));
  if (safe === 24) return '00h00';
  return `${String(safe).padStart(2, '0')}h00`;
}
