import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { UserRole } from '../../common/enums/roles.enum';
import { OrderStatus } from '../../common/enums/order-status.enum';
import { PaymentStatus } from '../../common/enums/payment-status.enum';
import { OrdersService } from './orders.service';
import { orderBalanceDistribution } from '../payments/utils/order-balance-distribution.util';
import { RESTAURANT_NOT_ORDERABLE_MESSAGE } from '../../common/utils/restaurant-orderable.util';

const RESTAURANT_ID = new Types.ObjectId();
const OTHER_RESTAURANT_ID = new Types.ObjectId();
const ITEM_A = new Types.ObjectId();
const ITEM_B = new Types.ObjectId();

/** Chaîne Mongoose minimale : findById(...).select('status').session(...) */
function restaurantQuery(doc: any) {
  return {
    select: jest.fn().mockReturnValue({
      session: jest.fn().mockResolvedValue(doc),
    }),
  };
}

const managerActor = {
  sub: new Types.ObjectId().toString(),
  email: 'manager@resto.cm',
  role: UserRole.MANAGER,
  restaurantId: String(RESTAURANT_ID),
};
const adminActor = {
  sub: new Types.ObjectId().toString(),
  email: 'admin@eat.cm',
  role: UserRole.ADMIN,
};

function menuDoc(overrides: Record<string, any> = {}) {
  return {
    _id: ITEM_A,
    name: 'Poulet DG',
    price: 1000,
    packagingCost: 100,
    stock: 10,
    isAvailable: true,
    isActive: true,
    onSite: true,
    categoryId: null,
    availableAccompanimentIds: [],
    ...overrides,
  };
}

function makeDto(overrides: Record<string, any> = {}) {
  return {
    restaurantId: String(RESTAURANT_ID),
    items: [
      { menuItemId: String(ITEM_A), quantity: 2 },
      { menuItemId: String(ITEM_B), quantity: 1 },
    ],
    tableLabel: 'Table 3',
    ...overrides,
  };
}

describe('OrdersService — commandes on-site', () => {
  let service: OrdersService;
  let menuModel: any;
  let orderModel: any;
  let zoneModel: any;
  let promoModel: any;
  let userModel: any;
  let cartModel: any;
  let promoRedemptionModel: any;
  let deliveryModel: any;
  let notifications: any;
  let inventory: any;
  let platformSettings: any;
  let payments: any;
  let auditLogs: any;
  let restaurantModel: any;
  let tableModel: any;
  let positionModel: any;
  let session: any;

  function menuFindChain(docs: any[]) {
    return {
      populate: jest.fn().mockReturnThis(),
      session: jest.fn().mockResolvedValue(docs),
    };
  }

  beforeEach(() => {
    menuModel = { find: jest.fn() };
    orderModel = {
      db: { startSession: jest.fn() },
      create: jest.fn(),
    };
    zoneModel = { findOne: jest.fn() };
    promoModel = { findOne: jest.fn() };
    userModel = {};
    cartModel = {};
    promoRedemptionModel = { create: jest.fn(), exists: jest.fn() };
    deliveryModel = { findOne: jest.fn() };
    notifications = {};
    inventory = { adjustStock: jest.fn().mockResolvedValue({}) };
    platformSettings = {
      assertOrderingOpen: jest.fn().mockResolvedValue(undefined),
      getNightTariffWindow: jest.fn().mockResolvedValue({
        startMinutes: 20 * 60 + 30,
        endMinutes: 8 * 60,
        timezone: 'Africa/Douala',
      }),
      getPaymentLimits: jest.fn().mockResolvedValue({
        encaissementMin: 100,
        encaissementMax: 500000,
        decaissementMin: 100,
        decaissementMax: 150000,
      }),
    };
    payments = {};
    auditLogs = { record: jest.fn() };
    restaurantModel = {
      findById: jest.fn(() => restaurantQuery({ status: 'active' })),
    };
    tableModel = { findOne: jest.fn() };
    positionModel = { findOne: jest.fn() };

    session = {
      startTransaction: jest.fn(),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      abortTransaction: jest.fn().mockResolvedValue(undefined),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    orderModel.db.startSession.mockResolvedValue(session);

    // La création renvoie un document enrichi (_id) pour vérifier la répartition.
    orderModel.create.mockImplementation(async (docs: any[]) =>
      docs.map((d) => ({ _id: new Types.ObjectId(), orderNumber: 'ORD-TEST-1', ...d })),
    );

    service = new OrdersService(
      menuModel,
      orderModel,
      zoneModel,
      promoModel,
      userModel,
      cartModel,
      promoRedemptionModel,
      deliveryModel,
      notifications,
      inventory,
      platformSettings,
      payments,
      auditLogs,
      restaurantModel,
      tableModel,
      positionModel,
    );
  });

  describe('createOnSite — succès', () => {
    beforeEach(() => {
      menuModel.find.mockReturnValue(menuFindChain([
        menuDoc({ _id: ITEM_A, price: 1000 }),
        menuDoc({ _id: ITEM_B, price: 500, packagingCost: 0 }),
      ]));
    });

    it('manager : snapshot pricing = Σ prix×qty, frais tous à 0, orderType on_site, userId = staff', async () => {
      const order = await service.createOnSite(managerActor, makeDto());

      expect(order.orderType).toBe('on_site');
      expect(String(order.userId)).toBe(managerActor.sub);
      expect(String(order.restaurantId)).toBe(String(RESTAURANT_ID));
      expect(order.deliveryAddress).toBeUndefined();
      expect(order.tableLabel).toBe('Table 3');
      expect(order.pricingSnapshot).toEqual({
        itemsSubtotal: 2500,
        packagingTotal: 0,
        deliveryFee: 0,
        platformFee: 0,
        promoDiscount: 0,
        paymentAmount: 2500,
        grandTotal: 2500,
        categorySystemFeeTotal: 0,
        balanceDistributionVersion: 3,
      });
      expect(order.items).toHaveLength(2);
      expect(order.items[0].subtotal).toBe(2000);
    });

    it('répartition v3 : 100 % au restaurant (systemAmount=0, driverAmount=0)', async () => {
      const order = await service.createOnSite(managerActor, makeDto());

      const dist = orderBalanceDistribution(order);
      expect(dist.restaurantAmount).toBe(2500);
      expect(dist.systemAmount).toBe(0);
      expect(dist.driverAmount).toBe(0);
    });

    it('stock décrémenté atomiquement dans la transaction', async () => {
      await service.createOnSite(managerActor, makeDto());

      expect(inventory.adjustStock.mock.calls).toEqual([
        [ITEM_A, -2, session],
        [ITEM_B, -1, session],
      ]);
      expect(session.commitTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('assertOrderingOpen appliqué aux commandes on-site', async () => {
      await service.createOnSite(managerActor, makeDto());

      expect(platformSettings.assertOrderingOpen).toHaveBeenCalledTimes(1);
    });

    it('audit journalisé en order.create_on_site', async () => {
      const order = await service.createOnSite(managerActor, makeDto());

      expect(auditLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'order.create_on_site',
          actorId: managerActor.sub,
          actorRole: UserRole.MANAGER,
          resourceId: String(order._id),
        }),
      );
    });

    it('admin : restaurantId du DTO accepté', async () => {
      const order = await service.createOnSite(adminActor, makeDto());

      expect(String(order.restaurantId)).toBe(String(RESTAURANT_ID));
    });

    it('manager : restaurantId du DTO forcé à son propre restaurant', async () => {
      await service.createOnSite(managerActor, { ...makeDto(), restaurantId: managerActor.restaurantId });

      expect(String(orderModel.create.mock.calls[0][0][0].restaurantId)).toBe(String(RESTAURANT_ID));
    });
  });

  describe('createOnSite — refus', () => {
    it('item non-onSite (onSite: false) → INSUFFICIENT_STOCK structuré (unavailable), aucun stock décrémenté', async () => {
      // Le filtre canal exclut l'item non-onSite : seul ITEM_B (onSite par défaut) est renvoyé.
      menuModel.find.mockReturnValue(menuFindChain([
        menuDoc({ _id: ITEM_B, price: 500, packagingCost: 0 }),
      ]));

      const error = await service.createOnSite(managerActor, makeDto()).catch((e) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse()).toEqual(
        expect.objectContaining({
          code: 'INSUFFICIENT_STOCK',
          items: [
            expect.objectContaining({ menuItemId: String(ITEM_A), reason: 'unavailable' }),
          ],
        }),
      );
      // Le filtre canal est bien envoyé à Mongo ($ne: false, défensif).
      expect(menuModel.find.mock.calls[0][0]).toEqual(
        expect.objectContaining({ onSite: { $ne: false } }),
      );
      expect(inventory.adjustStock).not.toHaveBeenCalled();
      expect(orderModel.create).not.toHaveBeenCalled();
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('stock insuffisant → INSUFFICIENT_STOCK structuré avec quantité disponible', async () => {
      menuModel.find.mockReturnValue(menuFindChain([
        menuDoc({ _id: ITEM_A, stock: 1 }),
        menuDoc({ _id: ITEM_B, price: 500, packagingCost: 0 }),
      ]));

      const error = await service.createOnSite(managerActor, makeDto()).catch((e) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse()).toEqual(
        expect.objectContaining({
          code: 'INSUFFICIENT_STOCK',
          items: [
            expect.objectContaining({
              menuItemId: String(ITEM_A),
              requested: 2,
              available: 1,
              reason: 'insufficient',
            }),
          ],
        }),
      );
      expect(inventory.adjustStock).not.toHaveBeenCalled();
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('manager cross-restaurant → 403, aucune transaction ni requête menu', async () => {
      await expect(
        service.createOnSite(managerActor, { ...makeDto(), restaurantId: String(OTHER_RESTAURANT_ID) }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(orderModel.db.startSession).not.toHaveBeenCalled();
      expect(menuModel.find).not.toHaveBeenCalled();
      expect(inventory.adjustStock).not.toHaveBeenCalled();
    });

    it('sans items → 400, transaction annulée', async () => {
      await expect(service.createOnSite(managerActor, { ...makeDto(), items: [] })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(orderModel.create).not.toHaveBeenCalled();
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('rôle CLIENT → 403 (défense en profondeur, seul le personnel crée au comptoir)', async () => {
      await expect(
        service.createOnSite({ sub: 'client-1', role: UserRole.CLIENT }, makeDto()),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(orderModel.db.startSession).not.toHaveBeenCalled();
    });
  });

  describe('createOnSiteTableOrder — commande sur place depuis yChat (tout utilisateur authentifié)', () => {
    const clientActor = {
      sub: new Types.ObjectId().toString(),
      email: 'client@eat.cm',
      role: UserRole.CLIENT,
    };
    const TABLE_ID = new Types.ObjectId();
    const POSITION_ID = new Types.ObjectId();

    function tableDoc(overrides: Record<string, any> = {}) {
      return { _id: TABLE_ID, restaurantId: RESTAURANT_ID, label: 'Table 3', isActive: true, ...overrides };
    }
    function positionDoc(overrides: Record<string, any> = {}) {
      return { _id: POSITION_ID, restaurantId: RESTAURANT_ID, tableId: TABLE_ID, label: 'Siège 1', isActive: true, ...overrides };
    }

    beforeEach(() => {
      menuModel.find.mockReturnValue(menuFindChain([
        menuDoc({ _id: ITEM_A, price: 1000 }),
        menuDoc({ _id: ITEM_B, price: 500, packagingCost: 0 }),
      ]));
      // Mutation des objets partagés : le service garde la même référence.
      notifications.sendRestaurantOrderConfirmed = jest.fn().mockResolvedValue(undefined);
      notifications.sendOnSiteOrderConfirmed = jest.fn();
      notifications.sendStatusChanged = jest.fn().mockResolvedValue(undefined);
      userModel.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockResolvedValue({ firstName: 'Client', lastName: 'Test', phone: '+237600000000' }),
      });
      userModel.find = jest.fn().mockReturnValue({
        select: jest.fn().mockResolvedValue([
          { _id: new Types.ObjectId(), email: 'staff@resto.cm', phone: '+237699000000' },
        ]),
      });
    });

    it('client autorisé : commande READY (sans étapes intermédiaires), paymentRequired false, tableId/positionId stockés, userId = client', async () => {
      tableModel.findOne.mockResolvedValue(tableDoc());
      positionModel.findOne.mockResolvedValue(positionDoc());

      const order = await service.createOnSiteTableOrder(clientActor, makeDto({
        tableId: String(TABLE_ID),
        positionId: String(POSITION_ID),
      }));

      expect(order.orderType).toBe('on_site');
      expect(order.orderStatus).toBe(OrderStatus.READY);
      expect(order.paymentStatus).toBe(PaymentStatus.PENDING);
      expect(order.paymentRequired).toBe(false);
      // Aucune notification de changement d'état : la commande naît READY.
      expect(notifications.sendStatusChanged).not.toHaveBeenCalled();
      expect(String(order.userId)).toBe(clientActor.sub);
      expect(String(order.restaurantId)).toBe(String(RESTAURANT_ID));
      expect(String(order.tableId)).toBe(String(TABLE_ID));
      expect(String(order.positionId)).toBe(String(POSITION_ID));
      expect(order.tableLabel).toBe('Table 3');
      expect(order.seatLabel).toBe('Siège 1');
      expect(order.deliveryAddress).toBeUndefined();
      expect(order.pricingSnapshot).toEqual({
        itemsSubtotal: 2500,
        packagingTotal: 0,
        deliveryFee: 0,
        platformFee: 0,
        promoDiscount: 0,
        paymentAmount: 2500,
        grandTotal: 2500,
        categorySystemFeeTotal: 0,
        balanceDistributionVersion: 3,
      });
    });

    it('stock réservé atomiquement dans la transaction', async () => {
      tableModel.findOne.mockResolvedValue(tableDoc());
      positionModel.findOne.mockResolvedValue(positionDoc());

      await service.createOnSiteTableOrder(clientActor, makeDto({ positionId: String(POSITION_ID) }));

      expect(inventory.adjustStock.mock.calls).toEqual([
        [ITEM_A, -2, session],
        [ITEM_B, -1, session],
      ]);
      expect(session.commitTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('personnel notifié une fois : articles, quantités, prix, total et paid=false', async () => {
      tableModel.findOne.mockResolvedValue(tableDoc());
      positionModel.findOne.mockResolvedValue(positionDoc());

      await service.createOnSiteTableOrder(clientActor, makeDto({
        tableId: String(TABLE_ID),
        positionId: String(POSITION_ID),
      }));

      expect(notifications.sendRestaurantOrderConfirmed).toHaveBeenCalledTimes(1);
      const [recipients, input] = notifications.sendRestaurantOrderConfirmed.mock.calls[0];
      expect(recipients).toEqual([{ email: 'staff@resto.cm', phone: '+237699000000' }]);
      expect(input).toEqual(expect.objectContaining({
        orderNumber: expect.stringMatching(/^ORD-/),
        clientName: 'Client Test',
        clientPhone: '+237600000000',
        tableLabel: 'Table 3',
        seatLabel: 'Siège 1',
        total: 2500,
        paid: false,
        items: expect.arrayContaining([
          expect.objectContaining({ name: 'Poulet DG', quantity: 2, subtotal: 2000 }),
          expect.objectContaining({ quantity: 1, subtotal: 500 }),
        ]),
      }));
    });

    it('client notifié avec le détail de la commande et l\'engagement « servi d\'ici peu »', async () => {
      tableModel.findOne.mockResolvedValue(tableDoc());
      positionModel.findOne.mockResolvedValue(positionDoc());
      // `select()` sert à la fois à assertRestaurantOrderable (thenable +
      // .session) et à la notification client (await direct).
      restaurantModel.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockImplementation(() => {
          const query: any = Promise.resolve({ status: 'active', name: 'Chez Flambel' });
          query.session = jest.fn().mockResolvedValue({ status: 'active', name: 'Chez Flambel' });
          return query;
        }),
      });

      await service.createOnSiteTableOrder(clientActor, makeDto({
        tableId: String(TABLE_ID),
        positionId: String(POSITION_ID),
      }));

      expect(notifications.sendOnSiteOrderConfirmed).toHaveBeenCalledTimes(1);
      const [email, phone, input] = notifications.sendOnSiteOrderConfirmed.mock.calls[0];
      // Le mock client ne porte pas d'email : WhatsApp reste disponible.
      expect(email).toBeUndefined();
      expect(phone).toBe('+237600000000');
      expect(input).toEqual(expect.objectContaining({
        orderNumber: expect.stringMatching(/^ORD-/),
        restaurantName: 'Chez Flambel',
        tableLabel: 'Table 3',
        seatLabel: 'Siège 1',
        total: 2500,
        items: expect.arrayContaining([
          expect.objectContaining({ name: 'Poulet DG', quantity: 2, subtotal: 2000 }),
          expect.objectContaining({ quantity: 1, subtotal: 500 }),
        ]),
      }));
    });

    it('client sans email ni téléphone → aucune notification client', async () => {
      tableModel.findOne.mockResolvedValue(tableDoc());
      positionModel.findOne.mockResolvedValue(positionDoc());
      userModel.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockResolvedValue({ firstName: 'Client', lastName: 'Test' }),
      });

      await service.createOnSiteTableOrder(clientActor, makeDto({ positionId: String(POSITION_ID) }));

      expect(notifications.sendOnSiteOrderConfirmed).not.toHaveBeenCalled();
    });

    it('audit journalisé en order.create_on_site_table avec tableId/positionId/paymentAmount', async () => {
      tableModel.findOne.mockResolvedValue(tableDoc());
      positionModel.findOne.mockResolvedValue(positionDoc());

      const order = await service.createOnSiteTableOrder(clientActor, makeDto({ positionId: String(POSITION_ID) }));

      expect(auditLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'order.create_on_site_table',
          actorId: clientActor.sub,
          actorRole: UserRole.CLIENT,
          resourceId: String(order._id),
          metadata: expect.objectContaining({
            paymentAmount: 2500,
            tableId: String(TABLE_ID),
            positionId: String(POSITION_ID),
          }),
        }),
      );
    });

    it('position d\'un autre restaurant → 400, aucune transaction ni commande', async () => {
      // Le filtre (restaurantId + isActive) ne matche rien pour ce restaurant.
      positionModel.findOne.mockResolvedValue(null);

      const error = await service
        .createOnSiteTableOrder(clientActor, makeDto({ positionId: String(POSITION_ID) }))
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(orderModel.db.startSession).not.toHaveBeenCalled();
      expect(orderModel.create).not.toHaveBeenCalled();
    });

    it('position inactive → 400 (filtre isActive: true), aucune commande', async () => {
      positionModel.findOne.mockResolvedValue(null);

      const error = await service
        .createOnSiteTableOrder(clientActor, makeDto({ positionId: String(POSITION_ID) }))
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(orderModel.create).not.toHaveBeenCalled();
    });

    it('table de la position inactive/absente → 400, aucune commande', async () => {
      positionModel.findOne.mockResolvedValue(positionDoc());
      tableModel.findOne.mockResolvedValue(null);

      const error = await service
        .createOnSiteTableOrder(clientActor, makeDto({ positionId: String(POSITION_ID) }))
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(orderModel.create).not.toHaveBeenCalled();
    });

    it('tableId seul : positionId null, label de la Table utilisé, siège absent', async () => {
      tableModel.findOne.mockResolvedValue(tableDoc({ label: 'Terrasse 1' }));

      const order = await service.createOnSiteTableOrder(clientActor, makeDto({
        tableLabel: 'Saisie libre',
        tableId: String(TABLE_ID),
      }));

      expect(String(order.tableId)).toBe(String(TABLE_ID));
      expect(order.positionId).toBeNull();
      expect(order.tableLabel).toBe('Terrasse 1');
      expect(order.seatLabel).toBeNull();
    });

    it('ni table ni position : commande créée sans indication de siège (tableLabel libre conservée)', async () => {
      const order = await service.createOnSiteTableOrder(clientActor, makeDto());

      expect(order.tableId).toBeNull();
      expect(order.positionId).toBeNull();
      expect(order.tableLabel).toBe('Table 3');
      expect(order.orderStatus).toBe(OrderStatus.READY);
    });

    it('manager cross-restaurant → 403 (même règle de scoping que createOnSite)', async () => {
      await expect(
        service.createOnSiteTableOrder(managerActor, { ...makeDto(), restaurantId: String(OTHER_RESTAURANT_ID) }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(orderModel.db.startSession).not.toHaveBeenCalled();
    });

    it('manager : restaurantId du DTO forcé à son propre restaurant', async () => {
      tableModel.findOne.mockResolvedValue(tableDoc());

      await service.createOnSiteTableOrder(managerActor, makeDto({
        restaurantId: managerActor.restaurantId,
        tableId: String(TABLE_ID),
      }));

      expect(String(orderModel.create.mock.calls[0][0][0].restaurantId)).toBe(String(RESTAURANT_ID));
    });

    it('assertOrderingOpen appliqué (mêmes heures de service que la livraison)', async () => {
      tableModel.findOne.mockResolvedValue(tableDoc());

      await service.createOnSiteTableOrder(clientActor, makeDto());

      expect(platformSettings.assertOrderingOpen).toHaveBeenCalledTimes(1);
    });
  });

  describe('createOnSite (staff) — table/position optionnelles', () => {
    beforeEach(() => {
      menuModel.find.mockReturnValue(menuFindChain([
        menuDoc({ _id: ITEM_A, price: 1000 }),
        menuDoc({ _id: ITEM_B, price: 500, packagingCost: 0 }),
      ]));
    });

    it('stocke tableId/positionId/seatLabel et le label de la Table quand fournis, flux paiement inchangé', async () => {
      const TABLE_ID = new Types.ObjectId();
      const POSITION_ID = new Types.ObjectId();
      tableModel.findOne.mockResolvedValue({ _id: TABLE_ID, restaurantId: RESTAURANT_ID, label: 'Table 7', isActive: true });
      positionModel.findOne.mockResolvedValue({ _id: POSITION_ID, restaurantId: RESTAURANT_ID, tableId: TABLE_ID, label: 'Siège 2', isActive: true });

      await service.createOnSite(managerActor, makeDto({
        tableLabel: 'Saisie libre',
        tableId: String(TABLE_ID),
        positionId: String(POSITION_ID),
      }));

      const created = orderModel.create.mock.calls[0][0][0];
      expect(String(created.tableId)).toBe(String(TABLE_ID));
      expect(String(created.positionId)).toBe(String(POSITION_ID));
      expect(created.tableLabel).toBe('Table 7'); // le label de la Table prime
      expect(created.seatLabel).toBe('Siège 2');
      expect(created.paymentStatus).toBe(PaymentStatus.PENDING);
      expect(created.orderStatus).toBe(OrderStatus.PENDING_PAYMENT);
    });

    it('sans tableId/positionId : tableLabel libre conservée, aucun lien table', async () => {
      await service.createOnSite(managerActor, makeDto());

      const created = orderModel.create.mock.calls[0][0][0];
      expect(created.tableLabel).toBe('Table 3');
      expect(created.tableId).toBeNull();
      expect(created.positionId).toBeNull();
    });
  });

  describe('readyForDelivery — file livraison', () => {
    it('exclut les commandes on_site (créées READY, jamais à livrer)', async () => {
      const find = jest.fn().mockReturnValue({
        populate: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      });
      orderModel.find = find;
      orderModel.countDocuments = jest.fn().mockResolvedValue(0);

      await service.readyForDelivery(1, 10);

      expect(find.mock.calls[0][0].orderType).toEqual({ $ne: 'on_site' });
    });
  });

  describe('updateStatus — garde paiement pour les commandes sans paiement', () => {
    beforeEach(() => {
      userModel.findById = jest.fn().mockResolvedValue(null);
      deliveryModel.findOne = jest.fn().mockResolvedValue(null);
    });

    function confirmedOrder(overrides: Record<string, any> = {}) {
      return {
        _id: new Types.ObjectId(),
        orderNumber: 'ORD-TABLE-1',
        orderStatus: OrderStatus.CONFIRMED,
        paymentStatus: PaymentStatus.PENDING,
        paymentRequired: false,
        restaurantId: RESTAURANT_ID,
        userId: new Types.ObjectId(),
        save: jest.fn().mockResolvedValue(undefined),
        ...overrides,
      };
    }

    it('CONFIRMED → PREPARING autorisé sans PAID quand paymentRequired === false', async () => {
      const order = confirmedOrder();
      orderModel.findById = jest.fn().mockResolvedValue(order);

      const result = await service.updateStatus(
        String(order._id),
        { orderStatus: OrderStatus.PREPARING },
        managerActor,
      );

      expect(result.orderStatus).toBe(OrderStatus.PREPARING);
      expect(order.save).toHaveBeenCalledTimes(1);
    });

    it('toujours bloqué sans PAID quand paymentRequired === true (défaut)', async () => {
      const order = confirmedOrder({ paymentRequired: true });
      orderModel.findById = jest.fn().mockResolvedValue(order);

      const error = await service
        .updateStatus(String(order._id), { orderStatus: OrderStatus.PREPARING }, managerActor)
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe('La commande doit être payée avant de poursuivre sa préparation');
      expect(order.save).not.toHaveBeenCalled();
    });
  });

  describe('bornes d’encaissement (payment.limits) sur le montant de la commande', () => {
    const deliveryAddressDto = { city: 'Douala', district: 'Akwa', details: 'Rue 123' };
    // Sur-mesure : Poulet DG x2 (2000) + emballage 2×100 + frais de zone 500 = 2700 XAF.
    const DELIVERY_AMOUNT = 2700;
    const ON_SITE_AMOUNT = 2500;

    function setLimits(overrides: Record<string, number>) {
      platformSettings.getPaymentLimits.mockResolvedValue({
        encaissementMin: 100,
        encaissementMax: 500000,
        decaissementMin: 100,
        decaissementMax: 150000,
        ...overrides,
      });
    }

    function setDeliveryZone() {
      zoneModel.findOne.mockReturnValue({
        session: jest.fn().mockResolvedValue({ time: 30, deliveryFee: 500, mapLink: '' }),
      });
      menuModel.find.mockReturnValue(menuFindChain([menuDoc({ _id: ITEM_A, price: 1000, packagingCost: 100 })]));
    }

    const deliveryDto = () => ({
      restaurantId: String(RESTAURANT_ID),
      items: [{ menuItemId: String(ITEM_A), quantity: 2 }],
      ...deliveryAddressDto,
    });

    it('createOnSite : montant sous le minimum → refus, aucun décrément de stock, transaction annulée', async () => {
      menuModel.find.mockReturnValue(menuFindChain([
        menuDoc({ _id: ITEM_A, price: 1000 }),
        menuDoc({ _id: ITEM_B, price: 500, packagingCost: 0 }),
      ]));
      setLimits({ encaissementMin: 3000 });

      const error = await service.createOnSite(managerActor, makeDto()).catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe('Le montant de la commande doit être compris entre 3000 et 500000 XAF.');
      expect(inventory.adjustStock).not.toHaveBeenCalled();
      expect(orderModel.create).not.toHaveBeenCalled();
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('createOnSite : montant au-dessus du maximum → refus, aucun décrément de stock', async () => {
      menuModel.find.mockReturnValue(menuFindChain([
        menuDoc({ _id: ITEM_A, price: 1000 }),
        menuDoc({ _id: ITEM_B, price: 500, packagingCost: 0 }),
      ]));
      setLimits({ encaissementMax: ON_SITE_AMOUNT - 1 });

      const error = await service.createOnSite(managerActor, makeDto()).catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe('Le montant de la commande doit être compris entre 100 et 2499 XAF.');
      expect(inventory.adjustStock).not.toHaveBeenCalled();
      expect(orderModel.create).not.toHaveBeenCalled();
    });

    it('create (livraison) : montant hors bornes → refus avant le décrément de stock', async () => {
      setDeliveryZone();
      setLimits({ encaissementMin: 5000 });

      const error = await service.create('client-1', deliveryDto() as any).catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe('Le montant de la commande doit être compris entre 5000 et 500000 XAF.');
      expect(inventory.adjustStock).not.toHaveBeenCalled();
      expect(orderModel.create).not.toHaveBeenCalled();
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('createFromCart : montant hors bornes → refus, panier non vidé, aucun stock décrémenté', async () => {
      cartModel.findOne = jest.fn(() => ({
        session: jest.fn().mockResolvedValue({
          items: [{ menuItemId: ITEM_A, quantity: 2 }],
          restaurantId: RESTAURANT_ID,
        }),
      }));
      cartModel.findOneAndUpdate = jest.fn();
      setDeliveryZone();
      setLimits({ encaissementMax: DELIVERY_AMOUNT - 1 });

      const error = await service.createFromCart('client-1', deliveryAddressDto as any).catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe('Le montant de la commande doit être compris entre 100 et 2699 XAF.');
      expect(inventory.adjustStock).not.toHaveBeenCalled();
      expect(orderModel.create).not.toHaveBeenCalled();
      expect(cartModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('montant dans les bornes (bornes incluses) → commande créée', async () => {
      setDeliveryZone();
      setLimits({ encaissementMin: DELIVERY_AMOUNT, encaissementMax: DELIVERY_AMOUNT });

      const order = await service.create('client-1', deliveryDto() as any);

      expect(order.pricingSnapshot.paymentAmount).toBe(DELIVERY_AMOUNT);
      expect(inventory.adjustStock).toHaveBeenCalledWith(ITEM_A, -2, session);
    });

    it('preview reste informatif : un montant hors bornes n’est pas refusé', async () => {
      setDeliveryZone();
      setLimits({ encaissementMin: 5000 });

      const preview = await service.preview('client-1', deliveryDto() as any);

      expect(preview.pricingSnapshot.paymentAmount).toBe(DELIVERY_AMOUNT);
      expect(orderModel.create).not.toHaveBeenCalled();
    });
  });

  describe('T4 — garde adresse obligatoire pour les commandes delivery', () => {
    it('commande delivery sans adresse → 400 « Adresse de livraison requise »', async () => {
      const error = await service
        .create('client-1', {
          restaurantId: String(RESTAURANT_ID),
          items: [{ menuItemId: String(ITEM_A), quantity: 1 }],
        } as any)
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe('Adresse de livraison requise');
      expect(menuModel.find).not.toHaveBeenCalled();
      expect(zoneModel.findOne).not.toHaveBeenCalled();
      expect(inventory.adjustStock).not.toHaveBeenCalled();
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });
  });

  const deliveryAddress = { city: 'Douala', district: 'Akwa', details: 'Rue 123' };

  describe('B2 — une commande doit contenir au moins un article', () => {
    it('preview avec items vides → 400, aucun calcul', async () => {
      await expect(
        service.preview('client-1', { ...makeDto({ items: [] }), ...deliveryAddress } as any),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(menuModel.find).not.toHaveBeenCalled();
      expect(zoneModel.findOne).not.toHaveBeenCalled();
    });

    it('create avec items vides → 400, aucune commande, transaction annulée', async () => {
      await expect(
        service.create('client-1', { ...makeDto({ items: [] }), ...deliveryAddress } as any),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(orderModel.create).not.toHaveBeenCalled();
      expect(inventory.adjustStock).not.toHaveBeenCalled();
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('createFromCart avec panier vide → 400, aucune commande créée', async () => {
      cartModel.findOne = jest.fn(() => ({
        session: jest.fn().mockResolvedValue({ items: [], restaurantId: RESTAURANT_ID }),
      }));

      await expect(service.createFromCart('client-1', deliveryAddress as any)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(orderModel.create).not.toHaveBeenCalled();
    });

    it('createOnSite avec items vides → 400 (calculateOnSite)', async () => {
      await expect(service.createOnSite(managerActor, { ...makeDto(), items: [] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(menuModel.find).not.toHaveBeenCalled();
    });
  });

  describe('B3 — restaurant désactivé non commandable', () => {
    beforeEach(() => {
      restaurantModel.findById.mockReturnValue(restaurantQuery({ status: 'inactive' }));
    });

    it('preview → 400 message dédié, aucun calcul', async () => {
      const error = await service
        .preview('client-1', { ...makeDto(), ...deliveryAddress } as any)
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe(RESTAURANT_NOT_ORDERABLE_MESSAGE);
      expect(menuModel.find).not.toHaveBeenCalled();
      expect(zoneModel.findOne).not.toHaveBeenCalled();
    });

    it('create → 400, aucune commande créée, transaction annulée', async () => {
      const error = await service
        .create('client-1', { ...makeDto(), ...deliveryAddress } as any)
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe(RESTAURANT_NOT_ORDERABLE_MESSAGE);
      expect(orderModel.create).not.toHaveBeenCalled();
      expect(inventory.adjustStock).not.toHaveBeenCalled();
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('createFromCart → 400, panier non vidé', async () => {
      cartModel.findOne = jest.fn(() => ({
        session: jest.fn().mockResolvedValue({
          items: [{ menuItemId: ITEM_A, quantity: 1 }],
          restaurantId: RESTAURANT_ID,
        }),
      }));
      cartModel.findOneAndUpdate = jest.fn();

      const error = await service.createFromCart('client-1', deliveryAddress as any).catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe(RESTAURANT_NOT_ORDERABLE_MESSAGE);
      expect(orderModel.create).not.toHaveBeenCalled();
      expect(cartModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('previewFromCart → 400', async () => {
      cartModel.findOne = jest.fn(() => ({
        session: jest.fn().mockResolvedValue({
          items: [{ menuItemId: ITEM_A, quantity: 1 }],
          restaurantId: RESTAURANT_ID,
        }),
      }));

      const error = await service.previewFromCart('client-1', deliveryAddress as any).catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe(RESTAURANT_NOT_ORDERABLE_MESSAGE);
      expect(menuModel.find).not.toHaveBeenCalled();
    });

    it('createOnSite (staff) → 400, aucune transaction ouverte', async () => {
      const error = await service.createOnSite(managerActor, makeDto()).catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe(RESTAURANT_NOT_ORDERABLE_MESSAGE);
      expect(orderModel.db.startSession).not.toHaveBeenCalled();
      expect(menuModel.find).not.toHaveBeenCalled();
    });

    it('restaurant introuvable → 404', async () => {
      restaurantModel.findById.mockReturnValue(restaurantQuery(null));

      await expect(service.preview('client-1', { ...makeDto(), ...deliveryAddress } as any)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('C2 — clôture DELIVERED -> CLOSED', () => {
    function deliveredOrder(overrides: Record<string, any> = {}) {
      return {
        _id: new Types.ObjectId(),
        orderNumber: 'ORD-DELIVERED-1',
        orderStatus: OrderStatus.DELIVERED,
        paymentStatus: PaymentStatus.PAID,
        restaurantId: RESTAURANT_ID,
        userId: new Types.ObjectId(),
        save: jest.fn().mockResolvedValue(undefined),
        ...overrides,
      };
    }

    beforeEach(() => {
      userModel.findById = jest.fn().mockResolvedValue(null);
      deliveryModel.findOne = jest.fn().mockResolvedValue(null);
    });

    it('ADMIN : DELIVERED -> CLOSED réussit sans livraison active', async () => {
      const order = deliveredOrder();
      orderModel.findById = jest.fn().mockResolvedValue(order);

      const result = await service.updateStatus(
        String(order._id),
        { orderStatus: OrderStatus.CLOSED },
        adminActor,
      );

      expect(result.orderStatus).toBe(OrderStatus.CLOSED);
      expect(order.save).toHaveBeenCalledTimes(1);
      expect(deliveryModel.findOne).not.toHaveBeenCalled();
      expect(auditLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'order.update_status',
          metadata: expect.objectContaining({ from: OrderStatus.DELIVERED, to: OrderStatus.CLOSED }),
        }),
      );
    });

    it('MANAGER : DELIVERED -> CLOSED refusé (clôture réservée à ADMIN)', async () => {
      const order = deliveredOrder();
      orderModel.findById = jest.fn().mockResolvedValue(order);

      const error = await service
        .updateStatus(String(order._id), { orderStatus: OrderStatus.CLOSED }, managerActor)
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(order.save).not.toHaveBeenCalled();
      expect(deliveryModel.findOne).not.toHaveBeenCalled();
    });

    it('ASSIGNED -> DELIVERED sans livraison active reste refusé', async () => {
      const order = deliveredOrder({ orderStatus: OrderStatus.ASSIGNED });
      orderModel.findById = jest.fn().mockResolvedValue(order);

      const error = await service
        .updateStatus(String(order._id), { orderStatus: OrderStatus.DELIVERED }, adminActor)
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe('Aucune livraison active trouvée pour cette commande');
      expect(order.save).not.toHaveBeenCalled();
    });
  });
});
