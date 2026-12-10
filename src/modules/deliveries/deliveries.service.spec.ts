import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import { DeliveriesService } from './deliveries.service';
import { DeliveryStatus } from '../../common/enums/delivery-status.enum';
import { UserRole } from '../../common/enums/roles.enum';

describe('DeliveriesService — mes livraisons', () => {
  const driverId = new Types.ObjectId();
  const orderId = new Types.ObjectId();

  let deliveryModel: {
    find: jest.Mock;
    countDocuments: jest.Mock;
    collection: any;
  };
  let service: DeliveriesService;

  beforeEach(() => {
    const query: any = {
      populate: jest.fn(() => query),
      sort: jest.fn(() => query),
      skip: jest.fn(() => query),
      limit: jest.fn().mockResolvedValue([]),
    };
    deliveryModel = {
      find: jest.fn().mockReturnValue(query),
      countDocuments: jest.fn().mockResolvedValue(0),
      collection: { updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }) },
    };

    service = new DeliveriesService(
      deliveryModel as any,
      {} as any, // orderModel
      {} as any, // userModel
      {} as any, // restaurantModel
      {} as any, // deliveryZoneModel
      {} as any, // dispatchSettingsModel
      {} as any, // connection
      {} as any, // paymentsService
      {} as any, // notifications
      {} as any, // cronLease
    );
  });

  it('filtre driverId en ObjectId (livraisons auto-assignées)', async () => {
    await service.my(String(driverId), 1, 10, {
      status: 'assigned,out_for_delivery',
    });

    expect(deliveryModel.find).toHaveBeenCalledWith({
      driverId: new Types.ObjectId(String(driverId)),
      status: { $in: ['assigned', 'out_for_delivery'] },
    });
  });

  it('filtre orderId en ObjectId', async () => {
    await service.my(String(driverId), 1, 10, {
      orderId: String(orderId),
    });

    expect(deliveryModel.find).toHaveBeenCalledWith({
      driverId: new Types.ObjectId(String(driverId)),
      orderId: new Types.ObjectId(String(orderId)),
    });
  });

  it('normalise les anciens driverId/orderId stockés en string au boot', async () => {
    await service.onModuleInit();

    expect(deliveryModel.collection.updateMany).toHaveBeenCalledTimes(2);
    expect(deliveryModel.collection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        driverId: expect.objectContaining({ $type: 'string' }),
      }),
      expect.any(Array),
    );
  });
});

describe('DeliveriesService — réassignation de livreur (C1)', () => {
  const RESTAURANT_ID = new Types.ObjectId();
  const OTHER_RESTAURANT_ID = new Types.ObjectId();
  const DELIVERY_ID = new Types.ObjectId();
  const ORDER_ID = new Types.ObjectId();
  const OLD_DRIVER_ID = new Types.ObjectId();
  const NEW_DRIVER_ID = new Types.ObjectId();

  const managerActor = {
    sub: new Types.ObjectId().toString(),
    role: UserRole.MANAGER,
    restaurantId: String(RESTAURANT_ID),
  };
  const adminActor = { sub: new Types.ObjectId().toString(), role: UserRole.ADMIN };

  let delivery: any;
  let order: any;
  let newDriver: any;
  let deliveryModel: any;
  let orderModel: any;
  let userModel: any;
  let dbSession: any;
  let connection: any;
  let service: DeliveriesService;

  /** Chaîne Mongoose minimale : ...(...).session(session) → doc */
  const sessionQuery = (doc: any) => ({ session: jest.fn().mockResolvedValue(doc) });

  beforeEach(() => {
    delivery = {
      _id: DELIVERY_ID,
      orderId: ORDER_ID,
      driverId: OLD_DRIVER_ID,
      status: DeliveryStatus.ASSIGNED,
      save: jest.fn().mockResolvedValue(undefined),
    };
    order = {
      _id: ORDER_ID,
      restaurantId: RESTAURANT_ID,
      assignedDriverId: OLD_DRIVER_ID,
      save: jest.fn().mockResolvedValue(undefined),
    };
    newDriver = {
      _id: NEW_DRIVER_ID,
      role: UserRole.DRIVER,
      isActive: true,
      isDriverAvailable: true,
      restaurantId: RESTAURANT_ID,
    };

    deliveryModel = {
      findById: jest.fn(() => sessionQuery(delivery)),
      findOne: jest.fn(() => sessionQuery(null)),
      countDocuments: jest.fn(() => sessionQuery(0)),
    };
    orderModel = { findById: jest.fn(() => sessionQuery(order)) };
    userModel = {
      findById: jest.fn(() => sessionQuery(newDriver)),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    dbSession = {
      withTransaction: jest.fn(async (fn: () => Promise<void>) => fn()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    connection = { startSession: jest.fn().mockResolvedValue(dbSession) };

    service = new DeliveriesService(
      deliveryModel,
      orderModel,
      userModel,
      {} as any, // restaurantModel
      {} as any, // deliveryZoneModel
      {} as any, // dispatchSettingsModel
      connection,
      {} as any, // paymentsService
      {} as any, // notifications
      {} as any, // cronLease
    );
    jest.spyOn(service as any, 'notifyDeliveryAssigned').mockResolvedValue(undefined);
  });

  it('MANAGER : réassigner une livraison d\'un autre restaurant → 403, rien n\'est écrit', async () => {
    order.restaurantId = OTHER_RESTAURANT_ID;

    await expect(
      service.reassignDriver(String(DELIVERY_ID), { driverId: String(NEW_DRIVER_ID) }, managerActor),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(delivery.save).not.toHaveBeenCalled();
    expect(order.save).not.toHaveBeenCalled();
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  it('MANAGER : réassigner une livraison de son restaurant avec un livreur du restaurant → OK', async () => {
    const result = await service.reassignDriver(
      String(DELIVERY_ID),
      { driverId: String(NEW_DRIVER_ID) },
      managerActor,
    );

    expect(result).toBe(delivery);
    expect(String(delivery.driverId)).toBe(String(NEW_DRIVER_ID));
    expect(String(order.assignedDriverId)).toBe(String(NEW_DRIVER_ID));
    expect(delivery.save).toHaveBeenCalledTimes(1);
    expect(order.save).toHaveBeenCalledTimes(1);
  });

  it('ADMIN : réassigner la livraison d\'un autre restaurant → OK (non restreint)', async () => {
    order.restaurantId = OTHER_RESTAURANT_ID;

    await service.reassignDriver(String(DELIVERY_ID), { driverId: String(NEW_DRIVER_ID) }, adminActor);

    expect(delivery.save).toHaveBeenCalledTimes(1);
  });

  it('MANAGER : livreur d\'un autre restaurant → 403', async () => {
    newDriver.restaurantId = OTHER_RESTAURANT_ID;

    await expect(
      service.reassignDriver(String(DELIVERY_ID), { driverId: String(NEW_DRIVER_ID) }, managerActor),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(delivery.save).not.toHaveBeenCalled();
  });

  it('nouveau livreur indisponible → 400 (cohérent avec assign)', async () => {
    newDriver.isDriverAvailable = false;

    const error = await service
      .reassignDriver(String(DELIVERY_ID), { driverId: String(NEW_DRIVER_ID) }, adminActor)
      .catch((e) => e);

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe('New driver is unavailable');
    expect(delivery.save).not.toHaveBeenCalled();
  });
});