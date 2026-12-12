import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { UserRole } from '../../common/enums/roles.enum';
import { RestaurantsService } from './restaurants.service';

describe('RestaurantsService — catégories par restaurant', () => {
  const restaurantId = new Types.ObjectId();
  const managerId = new Types.ObjectId();
  const catPlats = new Types.ObjectId();
  const catBoissons = new Types.ObjectId();
  const catDesserts = new Types.ObjectId();

  const actor = {
    sub: String(managerId),
    role: UserRole.MANAGER,
    restaurantId: String(restaurantId),
  };

  let restaurant: any;
  let model: any;
  let categoryModel: any;
  let service: RestaurantsService;

  const categoryDocs = [
    { _id: catPlats, name: 'Plats', image: '/uploads/plats.webp', isActive: true, order: 0 },
    { _id: catBoissons, name: 'Boissons', image: '/uploads/boissons.webp', isActive: true, order: 1 },
    { _id: catDesserts, name: 'Desserts', isActive: true, order: 2 },
  ];

  function stubCategories(docs: any[] = categoryDocs) {
    const lean = jest.fn().mockResolvedValue(docs);
    const sort = jest.fn().mockReturnValue({ lean });
    return { sort, lean };
  }

  beforeEach(() => {
    restaurant = {
      _id: restaurantId,
      status: 'active',
      categorySettings: [
        { categoryId: catBoissons, isVisible: false, order: 0 },
        { categoryId: catPlats, isVisible: true, order: 1 },
      ],
      save: jest.fn().mockResolvedValue(undefined),
    };
    model = {
      findById: jest.fn().mockResolvedValue(restaurant),
      findOne: jest.fn(),
    };
    categoryModel = {
      find: jest.fn().mockImplementation(() => stubCategories()),
    };
    service = new RestaurantsService(model as any, {} as any, categoryModel as any);
  });

  describe('listPublicCategories', () => {
    it('ne retourne que les catégories visibles, dans l’ordre du restaurant', async () => {
      model.findOne.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(restaurant),
        }),
      });

      const result = await service.listPublicCategories(String(restaurantId));

      expect(result.data.map((category: any) => String(category._id))).toEqual([
        String(catPlats),
        String(catDesserts),
      ]);
      // La surcharge d'ordre du restaurant est appliquée ; une catégorie sans
      // réglage passe après celles qui en ont un.
      expect(result.data[0].order).toBe(1);
      expect(result.data[1].order).toBeGreaterThan(1_000_000);
    });

    it('refuse un identifiant invalide', async () => {
      await expect(service.listPublicCategories('not-an-id')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(model.findOne).not.toHaveBeenCalled();
    });

    it('refuse un restaurant inactif', async () => {
      model.findOne.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null),
        }),
      });

      await expect(service.listPublicCategories(String(restaurantId))).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('getCategorySettings', () => {
    it('liste toutes les catégories actives avec leur réglage effectif', async () => {
      const result = await service.getCategorySettings(String(restaurantId), actor);

      expect(result.restaurantId).toBe(String(restaurantId));
      expect(result.categories.map((category: any) => category._id)).toEqual([
        String(catBoissons),
        String(catPlats),
        String(catDesserts),
      ]);
      expect(result.categories[0].isVisible).toBe(false);
      expect(result.categories[0].order).toBe(0);
      expect(result.categories[1].order).toBe(1);
      expect(result.categories[2].isVisible).toBe(true);
    });

    it('réserve les réglages au manager du restaurant', async () => {
      await expect(
        service.getCategorySettings(String(restaurantId), {
          ...actor,
          restaurantId: String(new Types.ObjectId()),
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(categoryModel.find).not.toHaveBeenCalled();
    });
  });

  describe('updateCategorySettings', () => {
    beforeEach(() => {
      // Deux appels différents : validation `$in` puis relecture des réglages.
      categoryModel.find.mockImplementation((filter: any) => {
        if (filter && filter._id && filter._id.$in) {
          return {
            select: jest.fn().mockReturnValue({
              lean: jest.fn().mockResolvedValue([{ _id: catPlats }, { _id: catBoissons }]),
            }),
          };
        }
        return stubCategories();
      });
    });

    it('normalise l’ordre et remplace les réglages', async () => {
      await service.updateCategorySettings(String(restaurantId), actor, {
        categories: [
          { categoryId: String(catBoissons), isVisible: false, order: 5 },
          { categoryId: String(catPlats), isVisible: true, order: 1 },
        ],
      });

      expect(restaurant.categorySettings).toEqual([
        { categoryId: catPlats, isVisible: true, order: 0 },
        { categoryId: catBoissons, isVisible: false, order: 1 },
      ]);
      expect(restaurant.save).toHaveBeenCalled();
    });

    it('refuse une catégorie en double', async () => {
      await expect(
        service.updateCategorySettings(String(restaurantId), actor, {
          categories: [
            { categoryId: String(catPlats), isVisible: true, order: 0 },
            { categoryId: String(catPlats), isVisible: false, order: 1 },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(restaurant.save).not.toHaveBeenCalled();
    });

    it('refuse une catégorie inconnue', async () => {
      categoryModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([{ _id: catPlats }]),
        }),
      });

      await expect(
        service.updateCategorySettings(String(restaurantId), actor, {
          categories: [
            { categoryId: String(catPlats), isVisible: true, order: 0 },
            { categoryId: String(catBoissons), isVisible: true, order: 1 },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(restaurant.save).not.toHaveBeenCalled();
    });
  });
});
