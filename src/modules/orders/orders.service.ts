import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { randomUUID } from 'crypto';
import { UserRole } from '../../common/enums/roles.enum';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { MenuItem, MenuItemDocument } from '../../database/schemas/menu-item.schema';
import { Order, OrderDocument } from '../../database/schemas/order.schema';
import { DeliveryZone, DeliveryZoneDocument } from '../../database/schemas/delivery-zone.schema';
import { PromoCode, PromoCodeDocument } from '../../database/schemas/promo-code.schema';
import { User, UserDocument } from '../../database/schemas/user.schema';
import { Cart, CartDocument } from '../../database/schemas/cart.schema';
import { Delivery, DeliveryDocument } from '../../database/schemas/delivery.schema';
import { Restaurant, RestaurantDocument } from '../../database/schemas/restaurant.schema';
import { Table, TableDocument } from '../../database/schemas/table.schema';
import { TablePosition, TablePositionDocument } from '../../database/schemas/table-position.schema';
import { PreviewOrderDto } from './dto/preview-order.dto';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { CheckoutFromCartDto } from './dto/checkout-from-cart.dto';
import { CreateOnSiteOrderDto } from './dto/create-on-site-order.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { MenuInventoryService } from '../menu/menu-inventory.service';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { PaymentsService } from '../payments/payments.service';
import { orderPaymentAmount } from '../payments/utils/order-balance-distribution.util';
import { OrderStatus } from '../../common/enums/order-status.enum';
import { PaymentStatus } from '../../common/enums/payment-status.enum';
import { buildPaginationMeta, normalizePagination } from '../../common/pagination/paginate';
import { buildContainsRegex } from '../../common/utils/search.util';
import { buildTimeSeriesStats } from '../../common/stats/time-series-stats';
import {
  PromoCodeRedemption,
  PromoCodeRedemptionDocument,
} from '../../database/schemas/promo-code-redemption.schema';
import {
  allowedManualOrderStatuses,
  canManuallyTransitionOrderStatus,
} from '../../common/utils/order-status-transition.util';
import { effectiveDeliveryFee } from '../../common/utils/delivery-tariff.util';
import { assertRestaurantOrderable } from '../../common/utils/restaurant-orderable.util';

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectModel(MenuItem.name) private menuModel: Model<MenuItemDocument>,
    @InjectModel(Order.name) private orderModel: Model<OrderDocument>,
    @InjectModel(DeliveryZone.name) private zoneModel: Model<DeliveryZoneDocument>,
    @InjectModel(PromoCode.name) private promoModel: Model<PromoCodeDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Cart.name) private cartModel: Model<CartDocument>,
    @InjectModel(PromoCodeRedemption.name)
    private promoRedemptionModel: Model<PromoCodeRedemptionDocument>,
    @InjectModel(Delivery.name) private deliveryModel: Model<DeliveryDocument>,
    private notifications: NotificationsService,
    private inventory: MenuInventoryService,
    private platformSettings: PlatformSettingsService,
    private payments: PaymentsService,
    private auditLogs: AuditLogsService,
    @InjectModel(Restaurant.name) private restaurantModel: Model<RestaurantDocument>,
    @InjectModel(Table.name) private tableModel: Model<TableDocument>,
    @InjectModel(TablePosition.name) private positionModel: Model<TablePositionDocument>,
  ) {}

  /** Une commande doit contenir au moins un article (défense en profondeur). */
  private assertItemsPresent(items: unknown[] | undefined | null) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestException('Au moins un article est requis');
    }
  }

  private async buildPreviewInputFromCart(userId: string, dto: CheckoutFromCartDto, session?: ClientSession): Promise<PreviewOrderDto> {
    const cart = await this.cartModel.findOne({ userId }).session(session || null);
    if (!cart || cart.items.length === 0) throw new BadRequestException('Cart is empty');
    if (!cart.restaurantId) throw new BadRequestException('Cart restaurant is not set');
    return {
      restaurantId: String(cart.restaurantId),
      items: cart.items.map((i) => ({
        menuItemId: String(i.menuItemId),
        quantity: i.quantity,
        accompanimentId: i.accompanimentId ? String(i.accompanimentId) : undefined,
        accompanimentName: i.accompanimentName || undefined,
      })),
      city: dto.city,
      district: dto.district,
      details: dto.details,
      promoCode: dto.promoCode,
      notes: dto.notes,
    };
  }

  private async placeOrderWithinSession(userId: string, dto: PreviewOrderDto, session: ClientSession) {
    this.assertItemsPresent(dto.items);
    // Garde : une commande delivery exige une adresse complète. La zone est
    // validée dans calculate(), mais on refuse ici une adresse absente AVANT
    // tout décrément de stock (les commandes on_site passent par createOnSite).
    if (!(dto.city && dto.district && dto.details)) {
      throw new BadRequestException('Adresse de livraison requise');
    }
    await assertRestaurantOrderable(this.restaurantModel, String(dto.restaurantId), session);
    const result = await this.calculate(dto, session, userId);
    await this.assertOrderAmountWithinLimits(result.pricingSnapshot);

    // Réservation atomique du stock : on décrémente chaque item dans la même
    // transaction que la création de la commande. Si un item n'a plus assez de
    // stock (race avec une autre commande), on transforme l'exception brute en
    // erreur structurée INSUFFICIENT_STOCK pour que le frontend puisse réagir.
    await this.reserveStockWithinSession(result.items, session);

    const [order] = await this.orderModel.create(
      [
        {
          orderNumber: `ORD-${Date.now()}-${randomUUID().slice(0, 5).toUpperCase()}`,
          userId,
          restaurantId: dto.restaurantId,
          items: result.items,
          deliveryAddress: { city: dto.city, district: dto.district, details: dto.details, mapLink: result.deliveryMapLink },
          pricingSnapshot: result.pricingSnapshot,
          deliveryEstimateMinutes: result.deliveryEstimateMinutes,
          promoCode: dto.promoCode?.toUpperCase(),
          paymentStatus: PaymentStatus.PENDING,
          orderStatus: OrderStatus.PENDING_PAYMENT,
          notes: dto.notes,
        },
      ],
      { session },
    );
    if (result.promo) {
      await this.consumePromoCode(result.promo, userId, order._id, session);
    }
    return order;
  }

  /**
   * Bornes d'encaissement (PlatformSettings.payment.limits) appliquées au
   * montant réellement facturé, soit la même valeur que `orderPaymentAmount`
   * utilisée par le paiement. Appelé dans la transaction, AVANT le décrément
   * de stock. La prévisualisation n'applique pas ce contrôle.
   */
  private async assertOrderAmountWithinLimits(pricingSnapshot: any) {
    const amount = orderPaymentAmount({ pricingSnapshot });
    const limits = await this.platformSettings.getPaymentLimits();
    if (amount < limits.encaissementMin || amount > limits.encaissementMax) {
      throw new BadRequestException(
        `Le montant de la commande doit être compris entre ${limits.encaissementMin} et ${limits.encaissementMax} XAF.`,
      );
    }
  }

  /**
   * Décrément atomique du stock dans la transaction courante. Commun aux
   * commandes delivery (placeOrderWithinSession) et on-site (createOnSite) :
   * si un item n'a plus assez de stock (race avec une autre commande),
   * l'exception brute est transformée en erreur structurée INSUFFICIENT_STOCK
   * pour que le frontend puisse réagir.
   */
  private async reserveStockWithinSession(
    items: Array<{ menuItemId: any; name: string; quantity: number }>,
    session: ClientSession,
  ) {
    for (const item of items) {
      try {
        await this.inventory.adjustStock(item.menuItemId, -item.quantity, session);
      } catch (error: any) {
        const isInsufficient = /Insufficient stock/i.test(String(error?.message || ''));
        if (isInsufficient) {
          throw new BadRequestException({
            code: 'INSUFFICIENT_STOCK',
            message: `« ${item.name} » n'est plus disponible dans la quantité demandée.`,
            items: [{
              menuItemId: String(item.menuItemId),
              name: item.name,
              requested: item.quantity,
              available: 0,
              reason: 'insufficient',
            }],
          });
        }
        throw error;
      }
    }
  }

  private async consumePromoCode(
    promo: PromoCodeDocument,
    userId: string,
    orderId: Types.ObjectId,
    session: ClientSession,
  ) {
    try {
      await this.promoRedemptionModel.create(
        [{
          promoCodeId: promo._id,
          userId: new Types.ObjectId(userId),
          orderId,
          code: promo.code,
        }],
        { session },
      );
    } catch (error: any) {
      if (error?.code === 11000) {
        throw new BadRequestException('Vous avez déjà utilisé ce code promotionnel');
      }
      throw error;
    }

    const now = new Date();
    const usageFilter: any = {
      _id: promo._id,
      isActive: true,
      $and: [
        {
          $or: [
            { expirationDate: { $exists: false } },
            { expirationDate: null },
            { expirationDate: { $gte: now } },
          ],
        },
        {
          $or: [
            { usageLimit: { $exists: false } },
            { usageLimit: null },
            { $expr: { $lt: [{ $ifNull: ['$usedCount', 0] }, '$usageLimit'] } },
          ],
        },
      ],
    };
    const consumed = await this.promoModel.findOneAndUpdate(
      usageFilter,
      { $inc: { usedCount: 1 } },
      { new: true, session },
    );
    if (!consumed) {
      throw new BadRequestException('Ce code promotionnel a expiré ou sa limite d’utilisation est atteinte');
    }
  }

  private buildOrderListFilter(filters?: {
    q?: string;
    orderStatus?: OrderStatus;
    paymentStatus?: PaymentStatus;
    restaurantId?: string;
    userId?: string;
    from?: string;
    to?: string;
  }) {
    const filter: any = {};
    const qRegex = buildContainsRegex(filters?.q);
    if (qRegex) {
      filter.$or = [
        { orderNumber: qRegex },
        { promoCode: qRegex },
        { 'deliveryAddress.city': qRegex },
        { 'deliveryAddress.district': qRegex },
        { 'deliveryAddress.details': qRegex },
        { 'items.name': qRegex },
      ];
    }
    if (filters?.orderStatus) filter.orderStatus = filters.orderStatus;
    if (filters?.paymentStatus) filter.paymentStatus = filters.paymentStatus;
    if (filters?.restaurantId) filter.restaurantId = filters.restaurantId;
    if (filters?.userId) filter.userId = filters.userId;
    if (filters?.from || filters?.to) {
      filter.createdAt = {};
      if (filters.from) {
        const fromDate = new Date(filters.from);
        if (!Number.isNaN(fromDate.getTime())) filter.createdAt.$gte = fromDate;
      }
      if (filters.to) {
        const toDate = new Date(filters.to);
        if (!Number.isNaN(toDate.getTime())) filter.createdAt.$lte = toDate;
      }
      if (Object.keys(filter.createdAt).length === 0) delete filter.createdAt;
    }
    return filter;
  }

  private populateOrderDetail(order: OrderDocument) {
    return order.populate([
      { path: 'restaurantId' },
      {
        path: 'userId',
        select: 'firstName lastName email phone profileImage role restaurantId isActive isDriverAvailable isVerified',
      },
      {
        path: 'assignedDriverId',
        select: 'firstName lastName email phone profileImage role restaurantId isActive isDriverAvailable isVerified',
      },
    ]);
  }

  /**
   * Validation et snapshot des items, partagés entre les commandes delivery
   * (calculate) et on-site (calculateOnSite) : items → menuItems (avec filtre
   * canal optionnel), disponibilité/stock, accompagnements, limite par
   * catégorie. Lève une seule erreur structurée INSUFFICIENT_STOCK.
   */
  private async validateAndBuildItems(
    items: Array<{ menuItemId: string; quantity: number; accompanimentId?: string; accompanimentName?: string }>,
    restaurantId: string,
    session?: ClientSession,
    opts: { onSiteOnly?: boolean } = {},
  ) {
    const menuIds = items.map((i) => new Types.ObjectId(i.menuItemId));
    const itemFilter: any = { _id: { $in: menuIds }, restaurantId, isActive: true };
    if (opts.onSiteOnly) itemFilter.onSite = { $ne: false };
    const menuItems = await this.menuModel
      .find(itemFilter)
      .populate({ path: 'categoryId', select: 'name systemFeePerItem maxItemsPerOrder accompaniments' })
      .session(session || null);
    // Collecte tous les items manquants/désactivés/épuisés et lève une seule
    // erreur structurée `INSUFFICIENT_STOCK` pour permettre au frontend de
    // proposer des actions ciblées (réduire la quantité / retirer du panier).
    const stockIssues: Array<{
      menuItemId: string;
      name: string;
      requested: number;
      available: number;
      reason: 'unavailable' | 'insufficient';
    }> = [];

    for (const input of items) {
      const menu = menuItems.find((m) => m._id.toString() === input.menuItemId);
      if (!menu) {
        stockIssues.push({
          menuItemId: input.menuItemId,
          name: 'Plat indisponible',
          requested: input.quantity,
          available: 0,
          reason: 'unavailable',
        });
        continue;
      }
      if (!menu.isAvailable || (menu.stock || 0) <= 0) {
        stockIssues.push({
          menuItemId: input.menuItemId,
          name: menu.name,
          requested: input.quantity,
          available: 0,
          reason: 'unavailable',
        });
        continue;
      }
      if (menu.stock < input.quantity) {
        stockIssues.push({
          menuItemId: input.menuItemId,
          name: menu.name,
          requested: input.quantity,
          available: menu.stock,
          reason: 'insufficient',
        });
      }
    }

    if (stockIssues.length > 0) {
      throw new BadRequestException({
        code: 'INSUFFICIENT_STOCK',
        message: stockIssues.length === 1
          ? `« ${stockIssues[0].name} » n'est plus disponible dans la quantité demandée.`
          : `${stockIssues.length} articles de votre panier ne sont plus disponibles dans la quantité demandée.`,
        items: stockIssues,
      });
    }

    const builtItems = items.map((input) => {
      const menu = menuItems.find((m) => m._id.toString() === input.menuItemId);
      if (!menu) throw new BadRequestException('Invalid menu item');
      const category = menu.categoryId as any;
      // Commandes on-site : 100 % reversé au restaurant, aucun frais de
      // catégorie n'est prélevé (catégorieSystemFeeTotal forcé à 0).
      const systemFeePerItem = opts.onSiteOnly ? 0 : Math.max(0, Math.floor(Number(category?.systemFeePerItem || 0)));

      // Snapshot de l'accompagnement choisi par le client. On valide qu'il
      // appartient bien aux availableAccompanimentIds du menu item, sinon on
      // l'ignore pour éviter qu'une commande forgée n'inclue un accompagnement
      // arbitraire dans son historique.
      let accompanimentId: any = null;
      let accompanimentName = '';
      if (input.accompanimentId) {
        const available = (menu.availableAccompanimentIds || []).map((id: any) => String(id));
        if (available.includes(String(input.accompanimentId))) {
          accompanimentId = input.accompanimentId;
          accompanimentName = String(input.accompanimentName || '');
          // Fallback: si pas de nom transmis, on tente d'aller le chercher
          // dans la catégorie embarquée.
          if (!accompanimentName && category?.accompaniments) {
            const sub = (category.accompaniments || []).find(
              (a: any) => String(a._id) === String(input.accompanimentId),
            );
            if (sub) accompanimentName = sub.name || '';
          }
        }
      }

      return {
        menuItemId: menu._id,
        categoryId: category?._id || null,
        name: menu.name,
        unitPrice: menu.price,
        packagingCost: menu.packagingCost || 0,
        systemFeePerItem,
        systemFeeTotal: systemFeePerItem * input.quantity,
        quantity: input.quantity,
        subtotal: menu.price * input.quantity,
        accompanimentId,
        accompanimentName,
      };
    });

    const categoryQuantities = new Map<string, { name: string; limit: number; quantity: number }>();
    items.forEach((input) => {
      const menu = menuItems.find((candidate) => candidate._id.toString() === input.menuItemId);
      const category = menu?.categoryId as any;
      if (!category?._id) return;
      const categoryId = String(category._id);
      const current = categoryQuantities.get(categoryId) || {
        name: String(category.name || 'Cette catégorie'),
        limit: Math.max(0, Math.floor(Number(category.maxItemsPerOrder || 0))),
        quantity: 0,
      };
      current.quantity += input.quantity;
      categoryQuantities.set(categoryId, current);
    });
    for (const category of categoryQuantities.values()) {
      if (category.limit > 0 && category.quantity > category.limit) {
        throw new BadRequestException(
          `La catégorie "${category.name}" est limitée à ${category.limit} article(s) par commande`,
        );
      }
    }

    return builtItems;
  }

  private async calculate(dto: PreviewOrderDto, session?: ClientSession, userId?: string) {
    this.assertItemsPresent(dto.items);
    const restaurantId = String((dto.restaurantId as any)?._id ?? dto.restaurantId);
    const items = await this.validateAndBuildItems(dto.items, restaurantId, session);

    const zone = await this.zoneModel
      .findOne({ city: dto.city, district: dto.district, isActive: true })
      .session(session || null);
    if (!zone) throw new NotFoundException('Delivery zone not found');

    const itemsSubtotal = items.reduce((sum, i) => sum + i.subtotal, 0);
    const packagingTotal = items.reduce((sum, i) => sum + i.packagingCost * i.quantity, 0);
    const categorySystemFeeTotal = items.reduce((sum, i) => sum + i.systemFeeTotal, 0);
    // Tarif de nuit si la zone en a un et que l'heure tombe dans la plage
    // configurée dans les paramètres plateforme, sinon tarif du jour.
    const nightTariffWindow = await this.platformSettings.getNightTariffWindow();
    const deliveryFee = effectiveDeliveryFee(zone, nightTariffWindow);
    const deliveryEstimateMinutes = Number(zone.time || 0);
    const feeType = process.env.PLATFORM_FEE_TYPE || 'fixed'; // if fixed, PLATFORM_FEE_VALUE=value. if percentage, PLATFORM_FEE_VALUE=percentage
    const feeValue = Number(process.env.PLATFORM_FEE_VALUE || 0);
    const payableBeforePlatformFee = Number(itemsSubtotal + packagingTotal + deliveryFee);
    const platformFee = feeType === 'percentage' ? Math.ceil(payableBeforePlatformFee * feeValue / 100) : feeValue;

    let promoDiscount = 0;
    let promo: PromoCodeDocument | null = null;
    if (dto.promoCode) {
      promo = await this.promoModel
        .findOne({ code: dto.promoCode.toUpperCase(), isActive: true })
        .session(session || null);
      if (!promo) throw new BadRequestException('Promo code not found');
      if (promo.expirationDate && new Date(promo.expirationDate) < new Date()) throw new BadRequestException('Promo code expired');
      if (promo.usageLimit && promo.usedCount >= promo.usageLimit) throw new BadRequestException('Promo code limit reached');
      if (promo.minOrderAmount && itemsSubtotal < promo.minOrderAmount) throw new BadRequestException('Order below minimum promo amount');
      if (
        promo.applicableRestaurantIds?.length
        && !promo.applicableRestaurantIds.some((id) => String(id) === restaurantId)
      ) {
        throw new BadRequestException('Promo code not valid for this restaurant');
      }
      if (userId) {
        const alreadyUsed = await this.promoRedemptionModel
          .exists({ promoCodeId: promo._id, userId: new Types.ObjectId(userId) })
          .session(session || null);
        if (alreadyUsed) throw new BadRequestException('Vous avez déjà utilisé ce code promotionnel');
      }
      promoDiscount = Math.min(promo.amount, payableBeforePlatformFee);
    }
    const restaurantNetBeforeDelivery = itemsSubtotal + packagingTotal - promoDiscount;
    if (categorySystemFeeTotal > restaurantNetBeforeDelivery) {
      throw new BadRequestException(
        'Category system fees cannot exceed the items and packaging amount after discount',
      );
    }
    // Depuis la version 3, le frais de plateforme est réellement encaissé :
    // il fait partie du montant débité et il est crédité au compte système.
    const paymentAmount = Math.max(0, payableBeforePlatformFee - promoDiscount + platformFee);

    return {
      items,
      pricingSnapshot: {
        itemsSubtotal,
        packagingTotal,
        deliveryFee,
        platformFee,
        promoDiscount,
        paymentAmount,
        grandTotal: paymentAmount,
        categorySystemFeeTotal,
        balanceDistributionVersion: 3,
      },
      deliveryEstimateMinutes,
      deliveryMapLink: zone.mapLink || '',
      promo,
    };
  }

  async preview(userId: string, dto: PreviewOrderDto) {
    this.assertItemsPresent(dto.items);
    await assertRestaurantOrderable(this.restaurantModel, String(dto.restaurantId));
    return this.calculate(dto, undefined, userId);
  }

  /**
   * Calcul d'une commande on-site (au comptoir) : mêmes validations d'items
   * que la livraison (disponibilité, stock, accompagnements, limite par
   * catégorie) mais sans zone de livraison ni frais — 100 % reversé au
   * restaurant. Filtrage canal : un item avec `onSite: false` est traité
   * comme indisponible (erreur structurée INSUFFICIENT_STOCK).
   */
  async calculateOnSite(dto: CreateOnSiteOrderDto, session?: ClientSession) {
    this.assertItemsPresent(dto.items);
    const restaurantId = String((dto.restaurantId as any)?._id ?? dto.restaurantId);
    const items = await this.validateAndBuildItems(dto.items, restaurantId, session, { onSiteOnly: true });
    const itemsSubtotal = items.reduce((sum, i) => sum + i.subtotal, 0);
    return {
      items,
      pricingSnapshot: {
        itemsSubtotal,
        packagingTotal: 0,
        deliveryFee: 0,
        platformFee: 0,
        promoDiscount: 0,
        paymentAmount: itemsSubtotal,
        grandTotal: itemsSubtotal,
        categorySystemFeeTotal: 0,
        balanceDistributionVersion: 3,
      },
    };
  }

  /**
   * Création d'une commande on-site par le personnel (admin/manager/employé)
   * au nom du client de table. Le paiement DigiKuntz est ensuite initié par
   * le staff (initiate-direct). Manager/employé sont forcés à leur propre
   * restaurant ; `order.userId` est l'acteur staff (le client de table n'a
   * pas de compte rattaché ici).
   */
  async createOnSite(actor: any, dto: CreateOnSiteOrderDto) {
    // Défense en profondeur : l'endpoint est déjà protégé par @Roles.
    if (![UserRole.ADMIN, UserRole.MANAGER, UserRole.EMPLOYEE].includes(actor?.role)) {
      throw new ForbiddenException('Seul le personnel peut créer une commande on-site');
    }
    let restaurantId = String((dto.restaurantId as any)?._id ?? dto.restaurantId);
    if ([UserRole.MANAGER, UserRole.EMPLOYEE].includes(actor.role)) {
      if (!actor.restaurantId) throw new ForbiddenException('No restaurant assigned');
      if (restaurantId && restaurantId !== String(actor.restaurantId)) {
        throw new ForbiddenException('Vous ne pouvez créer des commandes que pour votre restaurant');
      }
      restaurantId = String(actor.restaurantId);
    }
    if (!restaurantId) throw new BadRequestException('restaurantId is required');
    await assertRestaurantOrderable(this.restaurantModel, restaurantId);

    // Mêmes heures de service que la livraison (assertOrderingOpen).
    await this.platformSettings.assertOrderingOpen();

    // Table/position optionnelles : si fournies, validées et utilisées pour
    // étiqueter la commande (le label de la Table prime sur la saisie libre).
    const seat = await this.resolveTableSeat(restaurantId, dto);

    const session = await this.orderModel.db.startSession();
    try {
      session.startTransaction();
      const result = await this.calculateOnSite({ ...dto, restaurantId }, session);
      await this.assertOrderAmountWithinLimits(result.pricingSnapshot);
      await this.reserveStockWithinSession(result.items, session);
      const [order] = await this.orderModel.create(
        [
          {
            orderNumber: `ORD-${Date.now()}-${randomUUID().slice(0, 5).toUpperCase()}`,
            userId: actor.sub,
            restaurantId,
            items: result.items,
            pricingSnapshot: result.pricingSnapshot,
            orderType: 'on_site',
            tableLabel: seat?.tableLabel || dto.tableLabel,
            tableId: seat?.tableId || null,
            positionId: seat?.positionId || null,
            seatLabel: seat?.seatLabel || null,
            paymentStatus: PaymentStatus.PENDING,
            orderStatus: OrderStatus.PENDING_PAYMENT,
            notes: dto.notes,
          },
        ],
        { session },
      );
      await session.commitTransaction();
      this.auditLogs.record({
        actorId: actor.sub,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'order.create_on_site',
        resourceType: 'order',
        resourceId: String(order._id),
        resourceLabel: order.orderNumber,
        metadata: {
          paymentAmount: (order as any).pricingSnapshot?.paymentAmount,
          restaurantId: String((order as any).restaurantId),
          itemCount: (order as any).items?.length,
          tableLabel: dto.tableLabel,
          tableId: seat?.tableId ? String(seat.tableId) : undefined,
          positionId: seat?.positionId ? String(seat.positionId) : undefined,
        },
        method: 'POST',
        path: '/orders/on-site',
        statusCode: 201,
      });
      return order;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      await session.endSession();
    }
  }

  /**
   * Résolution table / position (siège) pour une commande sur place. Si une
   * `positionId` est fournie, la position doit être active et appartenir au
   * restaurant, et sa table parente active aussi. Si seule `tableId` est
   * fournie, la table doit être active et du bon restaurant. Le label de la
   * Table prime sur la saisie libre `tableLabel`. Renvoie `null` si ni table
   * ni position n'est fournie. Ne journalise aucune donnée sensible.
   */
  private async resolveTableSeat(
    restaurantId: string,
    dto: { tableId?: string; positionId?: string; tableLabel?: string },
  ) {
    if (dto.positionId) {
      const position = await this.positionModel.findOne({
        _id: dto.positionId,
        restaurantId,
        isActive: true,
      });
      if (!position) {
        throw new BadRequestException('Position de table introuvable ou inactive pour ce restaurant');
      }
      const table = await this.tableModel.findOne({
        _id: position.tableId,
        restaurantId,
        isActive: true,
      });
      if (!table) {
        throw new BadRequestException('Table introuvable ou inactive pour ce restaurant');
      }
      return {
        tableId: table._id,
        positionId: position._id,
        tableLabel: table.label || dto.tableLabel,
        seatLabel: position.label || null,
      };
    }
    if (dto.tableId) {
      const table = await this.tableModel.findOne({
        _id: dto.tableId,
        restaurantId,
        isActive: true,
      });
      if (!table) {
        throw new BadRequestException('Table introuvable ou inactive pour ce restaurant');
      }
      return {
        tableId: table._id,
        positionId: null,
        tableLabel: table.label || dto.tableLabel,
        seatLabel: null,
      };
    }
    return null;
  }

  /**
   * Création d'une commande sur place depuis yChat (« Commander ») par TOUT
   * utilisateur authentifié (client compris). Validée SANS paiement :
   * `paymentRequired: false`, statut directement READY (prête à servir, sans
   * étapes intermédiaires ni notifications de changement d'état), table et
   * position (siège) portées par la commande. Zéro frais (calculateOnSite). Après
   * commit, le personnel du restaurant est notifié (liste des articles,
   * quantités, prix, TOTAL), le client reçoit sa confirmation détaillée
   * (« servi d'ici peu ») et un audit est journalisé.
   */
  async createOnSiteTableOrder(actor: any, dto: CreateOnSiteOrderDto) {
    let restaurantId = String((dto.restaurantId as any)?._id ?? dto.restaurantId);
    // Même règle de scoping que createOnSite : manager/employé sont forcés à
    // leur propre restaurant ; admin/client/livreur indiquent le restaurant.
    if ([UserRole.MANAGER, UserRole.EMPLOYEE].includes(actor.role)) {
      if (!actor.restaurantId) throw new ForbiddenException('No restaurant assigned');
      if (restaurantId && restaurantId !== String(actor.restaurantId)) {
        throw new ForbiddenException('Vous ne pouvez créer des commandes que pour votre restaurant');
      }
      restaurantId = String(actor.restaurantId);
    }
    if (!restaurantId) throw new BadRequestException('restaurantId is required');
    await assertRestaurantOrderable(this.restaurantModel, restaurantId);
    await this.platformSettings.assertOrderingOpen();

    const seat = await this.resolveTableSeat(restaurantId, dto);

    const session = await this.orderModel.db.startSession();
    try {
      session.startTransaction();
      const result = await this.calculateOnSite({ ...dto, restaurantId }, session);
      await this.assertOrderAmountWithinLimits(result.pricingSnapshot);
      await this.reserveStockWithinSession(result.items, session);
      const [order] = await this.orderModel.create(
        [
          {
            orderNumber: `ORD-${Date.now()}-${randomUUID().slice(0, 5).toUpperCase()}`,
            userId: actor.sub,
            restaurantId,
            items: result.items,
            pricingSnapshot: result.pricingSnapshot,
            orderType: 'on_site',
            tableId: seat?.tableId || null,
            positionId: seat?.positionId || null,
            tableLabel: seat?.tableLabel || dto.tableLabel,
            seatLabel: seat?.seatLabel || null,
            paymentStatus: PaymentStatus.PENDING,
            paymentRequired: false,
            // Commande sur place servie immédiatement : créée PRÊTE, sans
            // passage par confirmed/preparing (donc aucune notification de
            // changement d'état supplémentaire).
            orderStatus: OrderStatus.READY,
            notes: dto.notes,
          },
        ],
        { session },
      );
      await session.commitTransaction();

      // Les notifications (personnel + client) et l'audit ne doivent jamais
      // faire échouer la commande.
      await this.notifyRestaurantStaffNewOnSiteOrder(order, seat).catch((error: any) => {
        this.logger.warn(`Unable to notify restaurant staff for order ${order._id}: ${error?.message || error}`);
      });
      await this.notifyClientOnSiteOrderConfirmed(order, seat).catch((error: any) => {
        this.logger.warn(`Unable to notify client for order ${order._id}: ${error?.message || error}`);
      });
      this.auditLogs.record({
        actorId: actor.sub,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'order.create_on_site_table',
        resourceType: 'order',
        resourceId: String(order._id),
        resourceLabel: order.orderNumber,
        metadata: {
          paymentAmount: (order as any).pricingSnapshot?.paymentAmount,
          restaurantId: String((order as any).restaurantId),
          itemCount: (order as any).items?.length,
          tableId: seat?.tableId ? String(seat.tableId) : undefined,
          positionId: seat?.positionId ? String(seat.positionId) : undefined,
        },
        method: 'POST',
        path: '/orders/on-site/table',
        statusCode: 201,
      });
      return order;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      await session.endSession();
    }
  }

  /**
   * Notification du personnel du restaurant (manager + employés, plus le
   * `managerId` du restaurant) à la création d'une commande sur place
   * validée sans paiement. Même résolution de destinataires que
   * `payments.service.notifyRestaurantStaffOrderConfirmed`. Ne lève jamais :
   * l'échec est seulement loggé (warning).
   */
  private async notifyRestaurantStaffNewOnSiteOrder(order: any, seat: any) {
    const [client, restaurant, staff] = await Promise.all([
      this.userModel.findById(order.userId).select('firstName lastName email phone'),
      this.restaurantModel.findById(order.restaurantId).select('name managerId'),
      this.userModel.find({
        restaurantId: order.restaurantId,
        role: { $in: [UserRole.MANAGER, UserRole.EMPLOYEE] },
        isActive: { $ne: false },
      }).select('email phone'),
    ]);

    if (restaurant?.managerId) {
      const manager = await this.userModel
        .findOne({ _id: restaurant.managerId, isActive: { $ne: false } })
        .select('email phone');
      if (manager && !staff.some((member) => String(member._id) === String(manager._id))) {
        staff.push(manager);
      }
    }

    const clientName = `${client?.firstName || ''} ${client?.lastName || ''}`.trim()
      || client?.email || client?.phone || '';
    await this.notifications.sendRestaurantOrderConfirmed(
      staff.map((user) => ({ email: user.email, phone: user.phone })),
      {
        orderId: String(order._id),
        orderNumber: order.orderNumber,
        restaurantName: restaurant?.name,
        clientName,
        clientPhone: client?.phone,
        tableLabel: seat?.tableLabel,
        seatLabel: seat?.seatLabel,
        total: Number(order.pricingSnapshot?.grandTotal || 0),
        items: (order.items || []).map((item: any) => ({
          name: item.name,
          quantity: Number(item.quantity || 0),
          subtotal: Number(item.subtotal || 0),
        })),
        paid: false,
      },
    );
  }

  /**
   * Confirmation CLIENT d'une commande sur place (mode QR yChat). Le client
   * est l'acteur authentifié (`order.userId`) : on lui envoie le détail de
   * sa commande (articles, quantités, prix, total, table, siège) et
   * l'information qu'il sera servi d'ici peu, par email et WhatsApp selon
   * les coordonnées disponibles. Ne lève jamais : l'échec est loggé.
   */
  private async notifyClientOnSiteOrderConfirmed(order: any, seat: any) {
    const [client, restaurant] = await Promise.all([
      this.userModel.findById(order.userId).select('email phone'),
      this.restaurantModel.findById(order.restaurantId).select('name'),
    ]);
    if (!client?.email && !client?.phone) return;

    this.notifications.sendOnSiteOrderConfirmed(client.email, client.phone, {
      orderNumber: order.orderNumber,
      restaurantName: restaurant?.name,
      tableLabel: seat?.tableLabel || order.tableLabel,
      seatLabel: seat?.seatLabel || order.seatLabel,
      total: Number(order.pricingSnapshot?.grandTotal || 0),
      items: (order.items || []).map((item: any) => ({
        name: item.name,
        quantity: Number(item.quantity || 0),
        subtotal: Number(item.subtotal || 0),
      })),
    });
  }

  async previewFromCart(userId: string, dto: CheckoutFromCartDto) {
    const previewInput = await this.buildPreviewInputFromCart(userId, dto);
    await assertRestaurantOrderable(this.restaurantModel, String(previewInput.restaurantId));
    return this.calculate(previewInput, undefined, userId);
  }

  async create(userId: string, dto: PreviewOrderDto) {
    // Bloque la création hors fenêtre de service configurée
    // (PlatformSettings.ordering). Le contrôle frontend grise déjà l'UI mais
    // on revalide ici pour empêcher tout contournement par API directe.
    await this.platformSettings.assertOrderingOpen();

    const session = await this.orderModel.db.startSession();
    try {
      session.startTransaction();
      const order = await this.placeOrderWithinSession(userId, dto, session);
      await session.commitTransaction();
      this.auditLogs.record({
        actorId: userId,
        actorRole: UserRole.CLIENT,
        action: 'order.create',
        resourceType: 'order',
        resourceId: String(order._id),
        resourceLabel: order.orderNumber,
        metadata: { grandTotal: (order as any).grandTotal, restaurantId: String((order as any).restaurantId), itemCount: (order as any).items?.length },
        method: 'POST',
        path: '/orders',
        statusCode: 201,
      });
      return order;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async createFromCart(userId: string, dto: CheckoutFromCartDto) {
    await this.platformSettings.assertOrderingOpen();

    const session = await this.orderModel.db.startSession();
    try {
      session.startTransaction();
      const previewInput = await this.buildPreviewInputFromCart(userId, dto, session);
      const order = await this.placeOrderWithinSession(userId, previewInput, session);
      await this.cartModel.findOneAndUpdate(
        { userId },
        { restaurantId: null, items: [] },
        { session },
      );
      await session.commitTransaction();
      this.auditLogs.record({
        actorId: userId,
        actorRole: UserRole.CLIENT,
        action: 'order.create_from_cart',
        resourceType: 'order',
        resourceId: String(order._id),
        resourceLabel: order.orderNumber,
        metadata: { grandTotal: (order as any).grandTotal, restaurantId: String((order as any).restaurantId), itemCount: (order as any).items?.length },
        method: 'POST',
        path: '/orders/from-cart',
        statusCode: 201,
      });
      return order;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async myOrders(
    userId: string,
    page?: number,
    limit?: number,
    filters?: { q?: string; orderStatus?: OrderStatus; paymentStatus?: PaymentStatus; from?: string; to?: string },
  ) {
    const pagination = normalizePagination(page, limit);
    const filter = { userId, ...this.buildOrderListFilter(filters) };
    const [data, total] = await Promise.all([
      this.orderModel
        .find(filter)
        .populate({
          path: 'userId',
          select: 'firstName lastName email phone profileImage role restaurantId isActive isDriverAvailable isVerified',
        })
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      this.orderModel.countDocuments(filter),
    ]);

    return {
      data,
      meta: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async restaurantOrders(
    user: any,
    page?: number,
    limit?: number,
    filters?: {
      q?: string;
      orderStatus?: OrderStatus;
      paymentStatus?: PaymentStatus;
      restaurantId?: string;
      userId?: string;
      from?: string;
      to?: string;
    },
  ) {
    const pagination = normalizePagination(page, limit);
    let filter: any = this.buildOrderListFilter(filters);
    if ([UserRole.MANAGER, UserRole.EMPLOYEE].includes(user.role)) {
      filter = { ...filter, restaurantId: user.restaurantId };
    } else if (user.role === UserRole.DRIVER) {
      filter = { ...filter, assignedDriverId: user.sub };
    }

    const [data, total] = await Promise.all([
      this.orderModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      this.orderModel.countDocuments(filter),
    ]);

    return {
      data,
      meta: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  stats(user: any, period?: string, date?: string) {
    let filter: any = {};
    if ([UserRole.MANAGER, UserRole.EMPLOYEE].includes(user.role)) {
      filter.restaurantId = user.restaurantId;
    } else if (user.role === UserRole.DRIVER) {
      filter.assignedDriverId = user.sub;
    }
    return buildTimeSeriesStats(this.orderModel, period, date, filter);
  }

  async readyForDelivery(
    page?: number,
    limit?: number,
    filters?: {
      q?: string;
      status?: OrderStatus;
      restaurantId?: string;
      unassigned?: boolean;
      from?: string;
      to?: string;
    },
  ) {
    const processingStatuses: OrderStatus[] = [
      OrderStatus.PAID,
      OrderStatus.CONFIRMED,
      OrderStatus.PREPARING,
      OrderStatus.READY,
      OrderStatus.ASSIGNED,
      OrderStatus.OUT_FOR_DELIVERY,
    ];
    if (filters?.status && !processingStatuses.includes(filters.status)) {
      throw new BadRequestException(`status must be one of: ${processingStatuses.join(', ')}`);
    }

    const pagination = normalizePagination(page, limit);
    const orderStatusFilter = filters?.status
      ? filters.status
      : { $in: processingStatuses };
    const filter: any = {
      ...this.buildOrderListFilter({
        q: filters?.q,
        restaurantId: filters?.restaurantId,
        from: filters?.from,
        to: filters?.to,
      }),
      orderStatus: orderStatusFilter,
      // Les commandes sur place (yChat, créées READY) ne sont pas des
      // livraisons : elles ne doivent jamais apparaître dans la file
      // « prêtes pour livraison » des livreurs/ops.
      orderType: { $ne: 'on_site' },
    };
    if (filters?.unassigned) {
      const existingOr = Array.isArray(filter.$or) ? filter.$or : null;
      if (existingOr) delete filter.$or;
      filter.$and = [
        ...(Array.isArray(filter.$and) ? filter.$and : []),
        ...(existingOr ? [{ $or: existingOr }] : []),
        {
          $or: [
        { assignedDriverId: null },
        { assignedDriverId: { $exists: false } },
          ],
        },
      ];
    }

    const [data, total] = await Promise.all([
      this.orderModel
        .find(filter)
        .populate({ path: 'restaurantId' })
        .populate({ path: 'userId', select: 'firstName lastName email phone profileImage role restaurantId isActive isDriverAvailable isVerified' })
        .populate({ path: 'assignedDriverId', select: 'firstName lastName email phone profileImage role restaurantId isActive isDriverAvailable isVerified' })
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      this.orderModel.countDocuments(filter),
    ]);

    return {
      data,
      meta: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async findOneForActor(id: string, actor: any) {
    const order = await this.orderModel.findById(id);
    if (!order) throw new NotFoundException('Order not found');

    if (actor.role === UserRole.ADMIN) return this.populateOrderDetail(order);
    if (actor.role === UserRole.CLIENT && String(order.userId) === actor.sub) return this.populateOrderDetail(order);
    if ([UserRole.MANAGER, UserRole.EMPLOYEE].includes(actor.role) && String(order.restaurantId) === String(actor.restaurantId)) {
      return this.populateOrderDetail(order);
    }
    if (actor.role === UserRole.DRIVER && String(order.assignedDriverId) === actor.sub) {
      return this.populateOrderDetail(order);
    }

    throw new ForbiddenException('You are not allowed to access this order');
  }

  async updateStatus(id: string, dto: UpdateOrderStatusDto, actor: any) {
    const order = await this.orderModel.findById(id);
    if (!order) throw new NotFoundException('Order not found');

    const actorRole = actor.role as UserRole;

    if ([UserRole.MANAGER, UserRole.EMPLOYEE].includes(actorRole) && String(order.restaurantId) !== String(actor.restaurantId)) {
      throw new ForbiddenException('You can only update orders from your restaurant');
    }
    if (![UserRole.ADMIN, UserRole.MANAGER, UserRole.EMPLOYEE].includes(actorRole)) {
      throw new ForbiddenException('Les statuts de livraison doivent être modifiés depuis la livraison assignée');
    }

    const currentStatus = order.orderStatus as OrderStatus;
    if (!canManuallyTransitionOrderStatus(currentStatus, dto.orderStatus, actorRole)) {
      const allowed = allowedManualOrderStatuses(currentStatus, actorRole);
      throw new BadRequestException(
        allowed.length
          ? `Transition de commande invalide. Statut autorisé: ${allowed.join(', ')}`
          : `Aucune transition manuelle n'est autorisée depuis le statut ${currentStatus}`,
      );
    }
    // Les commandes sur place validées SANS paiement (paymentRequired: false)
    // n'exigent pas de statut PAID pour poursuivre la préparation.
    if (order.paymentStatus !== PaymentStatus.PAID && order.paymentRequired !== false) {
      throw new BadRequestException('La commande doit être payée avant de poursuivre sa préparation');
    }

    // Transitions liées à la livraison : mettre à jour la Delivery également.
    // DELIVERED n'est volontairement pas listé : la seule transition manuelle
    // depuis DELIVERED est CLOSED (ADMIN), qui ne touche plus à la Delivery
    // déjà terminale (cf. canManuallyTransitionOrderStatus).
    if ([OrderStatus.ASSIGNED, OrderStatus.OUT_FOR_DELIVERY].includes(currentStatus)) {
      const delivery = await this.deliveryModel.findOne({
        orderId: order._id,
        status: { $in: ['assigned', 'picked_up', 'out_for_delivery'] },
      });
      if (!delivery) {
        throw new BadRequestException('Aucune livraison active trouvée pour cette commande');
      }

      if (dto.orderStatus === OrderStatus.OUT_FOR_DELIVERY) {
        delivery.status = 'out_for_delivery';
        delivery.outForDeliveryAt = delivery.outForDeliveryAt || new Date();
        order.outForDeliveryAt = order.outForDeliveryAt || delivery.outForDeliveryAt;
      } else if (dto.orderStatus === OrderStatus.DELIVERED) {
        delivery.status = 'delivered';
        delivery.deliveredAt = delivery.deliveredAt || new Date();
        order.paymentConfirmedAt = order.paymentConfirmedAt || new Date();

        // Libérer le livreur s'il n'a plus d'autres livraisons actives
        const remainingActive = await this.deliveryModel.countDocuments({
          driverId: delivery.driverId,
          _id: { $ne: delivery._id },
          status: { $in: ['assigned', 'picked_up', 'out_for_delivery'] },
        });
        if (remainingActive === 0) {
          await this.userModel.updateOne(
            { _id: delivery.driverId, role: UserRole.DRIVER },
            { $set: { isDriverAvailable: true } },
          );
        }
      }

      await delivery.save();
      order.orderStatus = dto.orderStatus;
      await order.save();

      // Créditer le solde du livreur si livré
      if (dto.orderStatus === OrderStatus.DELIVERED) {
        await this.payments.ensurePaidOrderBalances(order, delivery.driverId).catch((error: any) => {
          // Le cron de réconciliation reprend la part livreur ; on trace
          // l'échec au lieu de le perdre silencieusement.
          this.logger.warn(
            `Failed to credit delivery share for order ${order._id}: ${error?.message || error}`,
          );
        });
      }

      const user = await this.userModel.findById(order.userId);
      if (user) await this.notifications.sendStatusChanged(user.email, user.phone, order.orderNumber, order.orderStatus);
      this.auditLogs.record({
        actorId: actor.sub,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'order.update_status',
        resourceType: 'order',
        resourceId: id,
        resourceLabel: order.orderNumber,
        metadata: { from: currentStatus, to: dto.orderStatus, deliveryId: String(delivery._id), restaurantId: String(order.restaurantId) },
        method: 'PATCH',
        path: `/orders/${id}/status`,
        statusCode: 200,
      });
      return order;
    }

    order.orderStatus = dto.orderStatus;
    await order.save();

    const user = await this.userModel.findById(order.userId);
    if (user) await this.notifications.sendStatusChanged(user.email, user.phone, order.orderNumber, order.orderStatus);
    this.auditLogs.record({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'order.update_status',
      resourceType: 'order',
      resourceId: id,
      resourceLabel: order.orderNumber,
      metadata: { from: currentStatus, to: dto.orderStatus, restaurantId: String(order.restaurantId) },
      method: 'PATCH',
      path: `/orders/${id}/status`,
      statusCode: 200,
    });
    return order;
  }
}
