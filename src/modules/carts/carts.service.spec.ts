import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { CartsService } from './carts.service';
import { RESTAURANT_NOT_ORDERABLE_MESSAGE } from '../../common/utils/restaurant-orderable.util';

const RESTAURANT_ID = new Types.ObjectId();
const MENU_ITEM_ID = new Types.ObjectId();
const USER_ID = new Types.ObjectId().toHexString();

function restaurantQuery(doc: any) {
  return {
    select: jest.fn().mockReturnValue({
      session: jest.fn().mockResolvedValue(doc),
    }),
  };
}

function menuItemDoc(overrides: Record<string, any> = {}) {
  return {
    _id: MENU_ITEM_ID,
    restaurantId: RESTAURANT_ID,
    name: 'Poulet DG',
    isActive: true,
    isAvailable: true,
    stock: 10,
    categoryId: null,
    availableAccompanimentIds: [],
    ...overrides,
  };
}

describe('CartsService — addItem', () => {
  let service: CartsService;
  let cartModel: any;
  let categoryModel: any;
  let menuModel: any;
  let restaurantModel: any;
  let cart: any;

  beforeEach(() => {
    cart = {
      _id: new Types.ObjectId(),
      userId: USER_ID,
      items: [],
      restaurantId: null,
      save: jest.fn().mockResolvedValue(undefined),
    };
    const populateQuery: any = {
      populate: jest.fn(() => populateQuery),
    };
    cartModel = {
      findOneAndUpdate: jest.fn().mockResolvedValue(cart),
      findById: jest.fn(() => populateQuery),
    };
    categoryModel = { findById: jest.fn() };
    menuModel = { findById: jest.fn().mockResolvedValue(menuItemDoc()) };
    restaurantModel = {
      findById: jest.fn(() => restaurantQuery({ status: 'active' })),
    };

    service = new CartsService(cartModel, categoryModel, menuModel, restaurantModel);
  });

  it('restaurant actif : l\'article est ajouté au panier', async () => {
    await service.addItem(USER_ID, { menuItemId: String(MENU_ITEM_ID), quantity: 2 } as any);

    expect(restaurantModel.findById).toHaveBeenCalledWith(String(RESTAURANT_ID));
    expect(cart.items).toHaveLength(1);
    expect(cart.restaurantId).toEqual(RESTAURANT_ID);
    expect(cart.save).toHaveBeenCalledTimes(1);
  });

  it('restaurant désactivé : 400 et panier intact', async () => {
    restaurantModel.findById.mockReturnValue(restaurantQuery({ status: 'inactive' }));

    const error = await service
      .addItem(USER_ID, { menuItemId: String(MENU_ITEM_ID), quantity: 1 } as any)
      .catch((e) => e);

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe(RESTAURANT_NOT_ORDERABLE_MESSAGE);
    expect(cart.items).toHaveLength(0);
    expect(cart.save).not.toHaveBeenCalled();
    expect(cartModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('restaurant introuvable : 404', async () => {
    restaurantModel.findById.mockReturnValue(restaurantQuery(null));

    await expect(
      service.addItem(USER_ID, { menuItemId: String(MENU_ITEM_ID), quantity: 1 } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(cart.save).not.toHaveBeenCalled();
  });
});
