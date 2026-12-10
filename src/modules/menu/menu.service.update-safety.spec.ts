import { ConflictException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { UserRole } from '../../common/enums/roles.enum';
import { deleteLocalUpload, deleteReplacedLocalUpload } from '../../common/utils/local-upload.util';
import { MenuService } from './menu.service';

jest.mock('../../common/utils/local-upload.util', () => ({
  deleteLocalUpload: jest.fn().mockResolvedValue(undefined),
  deleteReplacedLocalUpload: jest.fn().mockResolvedValue(undefined),
}));

const ITEM_ID = new Types.ObjectId().toString();
const RESTAURANT_A = new Types.ObjectId().toString();
const RESTAURANT_B = new Types.ObjectId().toString();
const OTHER_TENANT_FILE = '/uploads/menus/restaurant-b-private.webp';
const OWN_OLD_FILE = '/uploads/menus/restaurant-a-old.webp';
const NEW_FILE = '/uploads/menus/restaurant-a-new.webp';

describe('MenuService.updateForActor — sécurité fichiers et stock', () => {
  let service: MenuService;
  let model: { findOne: jest.Mock; findOneAndUpdate: jest.Mock; exists: jest.Mock };
  let favorites: { notifyBackInStock: jest.Mock };

  const item = (overrides: Record<string, any> = {}) => ({
    _id: ITEM_ID,
    name: 'Poulet DG',
    restaurantId: RESTAURANT_A,
    stock: 10,
    isAvailable: true,
    isActive: true,
    image: OWN_OLD_FILE,
    ...overrides,
  });

  const managerA = { role: UserRole.MANAGER, restaurantId: RESTAURANT_A };

  beforeEach(() => {
    jest.clearAllMocks();
    model = {
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
      exists: jest.fn(),
    };
    favorites = { notifyBackInStock: jest.fn() };
    const inventory = {
      normalizeAvailabilityForStock: (payload: any) =>
        payload.stock === undefined ? payload : { ...payload, isAvailable: payload.stock > 0 },
    };
    service = new MenuService(model as any, {} as any, {} as any, inventory as any, favorites as any);
  });

  describe('suppression de fichiers (A3)', () => {
    it('un manager ne peut pas supprimer le fichier d’un autre restaurant via un plat hors de son périmètre', async () => {
      // Le plat appartient à B : le filtre scopé (restaurantId = A) ne trouve rien.
      model.findOne.mockResolvedValue(null);

      await expect(
        service.updateForActor(managerA, ITEM_ID, { image: OTHER_TENANT_FILE }),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(model.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: ITEM_ID, restaurantId: expect.anything() }),
      );
      expect(deleteLocalUpload).not.toHaveBeenCalled();
      expect(deleteReplacedLocalUpload).not.toHaveBeenCalled();
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('un 404 (plat inexistant) ne supprime aucun fichier, même si un chemin est fourni', async () => {
      model.findOne.mockResolvedValue(null);

      await expect(
        service.updateForActor({ role: UserRole.ADMIN }, ITEM_ID, { image: OTHER_TENANT_FILE }),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(deleteLocalUpload).not.toHaveBeenCalled();
      expect(deleteReplacedLocalUpload).not.toHaveBeenCalled();
    });

    it('si la mise à jour ne s’applique pas (plat disparu entre-temps), aucun fichier n’est supprimé', async () => {
      model.findOne.mockResolvedValue(item());
      model.findOneAndUpdate.mockResolvedValue(null);
      model.exists.mockResolvedValue(null);

      await expect(
        service.updateForActor(managerA, ITEM_ID, { image: NEW_FILE }),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(deleteReplacedLocalUpload).not.toHaveBeenCalled();
      expect(deleteLocalUpload).not.toHaveBeenCalled();
    });

    it('après contrôle d’appartenance et mise à jour réussie, supprime seulement l’ancien fichier du plat', async () => {
      model.findOne.mockResolvedValue(item());
      model.findOneAndUpdate.mockResolvedValue(item({ image: NEW_FILE }));

      await service.updateForActor(managerA, ITEM_ID, { image: NEW_FILE });

      expect(deleteReplacedLocalUpload).toHaveBeenCalledTimes(1);
      expect(deleteReplacedLocalUpload).toHaveBeenCalledWith(OWN_OLD_FILE, NEW_FILE);
      // La suppression intervient après l'écriture, jamais avant.
      const writeOrder = model.findOneAndUpdate.mock.invocationCallOrder[0];
      const deleteOrder = (deleteReplacedLocalUpload as jest.Mock).mock.invocationCallOrder[0];
      expect(deleteOrder).toBeGreaterThan(writeOrder);
      // Jamais le chemin fourni par le client, seulement l'ancien fichier du plat.
      expect(deleteReplacedLocalUpload).not.toHaveBeenCalledWith(NEW_FILE, expect.anything());
    });
  });

  describe('compare-and-set sur le stock (R1)', () => {
    it('conflit : le stock a changé pendant la mise à jour → 409 Conflict, rien n’est écrasé ni supprimé', async () => {
      model.findOne.mockResolvedValue(item({ stock: 10 }));
      // Une commande a décrémenté le stock entre la lecture et l'écriture.
      model.findOneAndUpdate.mockResolvedValue(null);
      model.exists.mockResolvedValue({ _id: ITEM_ID });

      const promise = service.updateForActor(managerA, ITEM_ID, { stock: 10, image: NEW_FILE });

      await expect(promise).rejects.toBeInstanceOf(ConflictException);
      await expect(promise).rejects.toThrow(/Stock was modified/);
      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ _id: ITEM_ID, stock: 10 }),
        expect.objectContaining({ stock: 10 }),
        { new: true },
      );
      expect(deleteReplacedLocalUpload).not.toHaveBeenCalled();
      expect(favorites.notifyBackInStock).not.toHaveBeenCalled();
    });

    it('succès : le filtre contient le stock lu et le périmètre du manager, la valeur est appliquée', async () => {
      model.findOne.mockResolvedValue(item({ stock: 10 }));
      model.findOneAndUpdate.mockResolvedValue(item({ stock: 7, isAvailable: true }));

      const result = await service.updateForActor(managerA, ITEM_ID, { stock: 7 });

      expect(result).toEqual(expect.objectContaining({ stock: 7 }));
      const [filter, payload, options] = model.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual(
        expect.objectContaining({
          _id: ITEM_ID,
          stock: 10,
          restaurantId: expect.anything(),
        }),
      );
      expect(payload).toEqual(expect.objectContaining({ stock: 7, isAvailable: true }));
      expect(options).toEqual({ new: true });
      expect(model.exists).not.toHaveBeenCalled();
    });

    it('stock lu à 0 (ou champ absent) : la précondition accepte aussi un document sans champ stock', async () => {
      model.findOne.mockResolvedValue(item({ stock: 0, isAvailable: false }));
      model.findOneAndUpdate.mockResolvedValue(item({ stock: 3, isAvailable: true }));

      await service.updateForActor({ role: UserRole.ADMIN }, ITEM_ID, { stock: 3 });

      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: ITEM_ID, stock: { $in: [0, null] } },
        expect.objectContaining({ stock: 3 }),
        { new: true },
      );
    });

    it('une mise à jour sans stock ne pose pas de précondition sur le stock et ne lève pas de 409', async () => {
      model.findOne.mockResolvedValue(item());
      model.findOneAndUpdate.mockResolvedValue(null);

      await expect(
        service.updateForActor(managerA, ITEM_ID, { name: 'Nouveau nom' }),
      ).rejects.toBeInstanceOf(NotFoundException);

      const [filter] = model.findOneAndUpdate.mock.calls[0];
      expect(filter).not.toHaveProperty('stock');
      expect(model.exists).not.toHaveBeenCalled();
    });
  });
});
