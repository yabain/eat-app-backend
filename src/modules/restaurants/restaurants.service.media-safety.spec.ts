import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { UserRole } from '../../common/enums/roles.enum';
import { deleteLocalUpload, deleteReplacedLocalUpload } from '../../common/utils/local-upload.util';
import { RestaurantsService } from './restaurants.service';
import { RESTAURANT_PUBLIC_FIELDS, RESTAURANT_PUBLIC_SELECT } from './restaurant-public.projection';

jest.mock('../../common/utils/local-upload.util', () => ({
  deleteLocalUpload: jest.fn().mockResolvedValue(undefined),
  deleteReplacedLocalUpload: jest.fn().mockResolvedValue(undefined),
}));

const RESTAURANT_A = new Types.ObjectId().toString();
const RESTAURANT_B = new Types.ObjectId().toString();
const OTHER_TENANT_LOGO = '/uploads/restaurants/restaurant-b-logo.webp';
const OWN_OLD_LOGO = '/uploads/restaurants/restaurant-a-old-logo.webp';
const NEW_LOGO = '/uploads/restaurants/restaurant-a-new-logo.webp';

describe('RestaurantsService — fichiers média (A3)', () => {
  let service: RestaurantsService;
  let model: {
    findById: jest.Mock;
    findByIdAndUpdate: jest.Mock;
  };

  const restaurant = (overrides: Record<string, any> = {}) => ({
    _id: RESTAURANT_A,
    name: 'Chez Mimi',
    logo: OWN_OLD_LOGO,
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    model = { findById: jest.fn(), findByIdAndUpdate: jest.fn() };
    service = new RestaurantsService(model as any, {} as any, {} as any);
  });

  it('updateMedia : un manager ne peut pas faire supprimer le logo d’un autre restaurant (403, aucun fichier supprimé)', async () => {
    model.findById.mockResolvedValue(restaurant({ _id: RESTAURANT_B, logo: OTHER_TENANT_LOGO }));

    await expect(
      service.updateMedia(RESTAURANT_B, { logo: '/uploads/restaurants/new.webp' }, {
        role: UserRole.MANAGER,
        restaurantId: RESTAURANT_A,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(model.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(deleteLocalUpload).not.toHaveBeenCalled();
    expect(deleteReplacedLocalUpload).not.toHaveBeenCalled();
  });

  it('updateMedia : un 404 ne supprime aucun fichier, même si le DTO contient des chemins', async () => {
    model.findById.mockResolvedValue(null);

    await expect(
      service.updateMedia(RESTAURANT_B, { logo: OTHER_TENANT_LOGO, bannerImage: OTHER_TENANT_LOGO }, {
        role: UserRole.ADMIN,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(deleteLocalUpload).not.toHaveBeenCalled();
    expect(deleteReplacedLocalUpload).not.toHaveBeenCalled();
  });

  it('update : un 404 (identifiant inexistant) ne supprime aucun fichier', async () => {
    model.findById.mockResolvedValue(null);

    await expect(
      service.update(RESTAURANT_B, { logo: OTHER_TENANT_LOGO } as any, { role: UserRole.ADMIN }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(model.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(deleteLocalUpload).not.toHaveBeenCalled();
    expect(deleteReplacedLocalUpload).not.toHaveBeenCalled();
  });

  it('updateMedia : après contrôle et mise à jour réussie, ne supprime que l’ancien logo du restaurant', async () => {
    model.findById.mockResolvedValue(restaurant());
    model.findByIdAndUpdate.mockResolvedValue(restaurant({ logo: NEW_LOGO }));

    await service.updateMedia(RESTAURANT_A, { logo: NEW_LOGO }, {
      role: UserRole.MANAGER,
      restaurantId: RESTAURANT_A,
    });

    expect(deleteReplacedLocalUpload).toHaveBeenCalledWith(OWN_OLD_LOGO, NEW_LOGO);
    const writeOrder = model.findByIdAndUpdate.mock.invocationCallOrder[0];
    const deleteOrder = (deleteReplacedLocalUpload as jest.Mock).mock.invocationCallOrder[0];
    expect(deleteOrder).toBeGreaterThan(writeOrder);
  });
});

describe('RestaurantsService — projection publique (A2)', () => {
  let service: RestaurantsService;
  let model: { findOne: jest.Mock; aggregate: jest.Mock; countDocuments: jest.Mock };
  const select = jest.fn();

  const publicDoc = {
    _id: RESTAURANT_A,
    name: 'Chez Mimi',
    slug: 'chez-mimi',
    status: 'active',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    select.mockResolvedValue(publicDoc);
    model = {
      findOne: jest.fn().mockReturnValue({ select }),
      aggregate: jest.fn().mockResolvedValue([]),
      countDocuments: jest.fn().mockResolvedValue(0),
    };
    service = new RestaurantsService(model as any, {} as any, {} as any);
  });

  it('la liste blanche exclut autoWithdrawal, managerId et les champs internes', () => {
    const fields = RESTAURANT_PUBLIC_SELECT.split(' ');
    expect(fields).not.toContain('autoWithdrawal');
    expect(fields).not.toContain('managerId');
    expect(fields).not.toContain('categoryIds');
    expect(RESTAURANT_PUBLIC_FIELDS).toEqual(expect.arrayContaining(['name', 'slug', 'status', 'logo', 'phone1']));
  });

  it('findOne : applique la projection publique et ne populate pas le manager', async () => {
    const result = await service.findOne(RESTAURANT_A);

    expect(select).toHaveBeenCalledWith(RESTAURANT_PUBLIC_SELECT);
    expect(result).toBe(publicDoc);
  });

  it('findBySlug : applique la projection publique et ne populate pas le manager', async () => {
    await service.findBySlug('chez-mimi');

    expect(model.findOne).toHaveBeenCalledWith({ slug: 'chez-mimi', status: 'active' });
    expect(select).toHaveBeenCalledWith(RESTAURANT_PUBLIC_SELECT);
  });

  it('findOne : 404 si le restaurant est inactif ou absent', async () => {
    select.mockResolvedValueOnce(null);
    await expect(service.findOne(RESTAURANT_A)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('findPublic : le pipeline se termine par une projection en liste blanche', async () => {
    await service.findPublic(1, 20);

    const pipeline = model.aggregate.mock.calls[0][0] as Array<Record<string, any>>;
    const projectStage = pipeline[pipeline.length - 1];
    expect(projectStage).toHaveProperty('$project');
    expect(projectStage.$project).toEqual(
      expect.objectContaining({ name: 1, slug: 1, status: 1, phone1: 1, hasAvailableItems: 1 }),
    );
    expect(projectStage.$project).not.toHaveProperty('autoWithdrawal');
    expect(projectStage.$project).not.toHaveProperty('managerId');
    expect(projectStage.$project).not.toHaveProperty('displayOrder', 1);
  });
});
