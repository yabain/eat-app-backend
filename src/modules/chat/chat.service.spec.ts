import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { UserRole } from '../../common/enums/roles.enum';
import { CHAT_MESSAGE_TTL_HOURS } from '../../database/schemas/chat-message.schema';
import { CHAT_AVATAR_TTL_HOURS } from '../../database/schemas/chat-user.schema';
import { ChatService } from './chat.service';
import { ChatRealtimeService } from './chat-realtime.service';

const RESTAURANT_ID = new Types.ObjectId();
const TABLE_ID = new Types.ObjectId();
const OTHER_TABLE_ID = new Types.ObjectId();
const POSITION_ID = new Types.ObjectId();
const AVATAR_ID = new Types.ObjectId();
const USER_ID = new Types.ObjectId();

const manager = {
  sub: String(USER_ID),
  email: 'manager@resto.cm',
  role: UserRole.MANAGER,
  restaurantId: String(RESTAURANT_ID),
};

const table = { _id: TABLE_ID, restaurantId: RESTAURANT_ID, label: 'Table 3', isActive: true };
const position = {
  _id: POSITION_ID,
  restaurantId: RESTAURANT_ID,
  tableId: TABLE_ID,
  idQr: 'AbCdEfGh1234',
  label: 'Siège 1',
  isActive: true,
};

function makeService(overrides: Record<string, any> = {}) {
  const tableModel: any = {
    // Table active par défaut : le happy path de createAvatar en dépend (m5).
    findById: jest.fn().mockResolvedValue(table),
  };
  const positionModel: any = {
    findById: jest.fn(),
    findOne: jest.fn(),
    find: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    }),
  };
  const avatarModel: any = {
    create: jest.fn().mockImplementation(async (payload: any) => ({ _id: AVATAR_ID, ...payload })),
    findById: jest.fn(),
    findOne: jest.fn().mockReturnValue({ sort: jest.fn().mockResolvedValue(null) }),
    find: jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue([]),
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    }),
    findByIdAndUpdate: jest.fn().mockImplementation(async (_id: any, update: any) => ({
      _id,
      ...(update.$set || {}),
    })),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 2 }),
    deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    distinct: jest.fn().mockResolvedValue([]),
    collection: {
      indexes: jest.fn().mockResolvedValue([]),
      createIndex: jest.fn().mockResolvedValue('expiresAt_1'),
      dropIndex: jest.fn().mockResolvedValue(undefined),
    },
  };
  const messageModel: any = {
    create: jest.fn().mockImplementation(async (payload: any) => ({ _id: new Types.ObjectId(), ...payload })),
    find: jest.fn(),
    countDocuments: jest.fn(),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 5 }),
    distinct: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    findByIdAndUpdate: jest.fn().mockImplementation(async (_id: any, update: any) => ({ _id, ...update })),
  };
  const restaurantModel: any = {
    findOne: jest.fn().mockResolvedValue(null),
  };
  const userModel: any = {
    // Chaînable : findById(...).select(...).lean(). null → aucun user certifié.
    findById: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
    }),
  };
  const cronLease = { acquire: jest.fn().mockResolvedValue(true) };
  const realtime = new ChatRealtimeService();
  const emitSpies = {
    messageNew: jest.spyOn(realtime, 'emitMessageNew'),
    avatarJoined: jest.spyOn(realtime, 'emitAvatarJoined'),
    avatarLeft: jest.spyOn(realtime, 'emitAvatarLeft'),
    avatarRemoved: jest.spyOn(realtime, 'emitAvatarRemoved'),
    avatarUpdated: jest.spyOn(realtime, 'emitAvatarUpdated'),
    tableRemoved: jest.spyOn(realtime, 'emitTableRemoved'),
    messageStatus: jest.spyOn(realtime, 'emitMessageStatus'),
  };

  const service = new ChatService(
    overrides.tableModel || tableModel,
    overrides.positionModel || positionModel,
    overrides.avatarModel || avatarModel,
    overrides.messageModel || messageModel,
    overrides.restaurantModel || restaurantModel,
    overrides.userModel || userModel,
    realtime,
    overrides.cronLease || cronLease,
  );
  return {
    service,
    tableModel: overrides.tableModel || tableModel,
    positionModel: overrides.positionModel || positionModel,
    avatarModel: overrides.avatarModel || avatarModel,
    messageModel: overrides.messageModel || messageModel,
    restaurantModel: overrides.restaurantModel || restaurantModel,
    userModel: overrides.userModel || userModel,
    cronLease: overrides.cronLease || cronLease,
    realtime,
    emitSpies,
  };
}

describe('ChatService — résolution QR (by-qr)', () => {
  it('by-qr : retourne { position, tableId, restaurantId, myAvatar, myAvatars }', async () => {
    const { service, positionModel } = makeService();
    positionModel.findOne = jest.fn().mockResolvedValue(position);
    const result = await service.findPositionByQr(manager, 'AbCdEfGh1234');
    expect(positionModel.findOne).toHaveBeenCalledWith({ idQr: 'AbCdEfGh1234', isActive: true });
    expect(result.position).toEqual(position);
    expect(result.tableId).toBe(String(TABLE_ID));
    expect(result.restaurantId).toBe(String(RESTAURANT_ID));
    // Nom de la table (titre du chat de groupe côté client).
    expect(result.tableLabel).toBe('Table 3');
    // Aucun avatar de l'utilisateur à ce siège / dans ce restaurant.
    expect(result.myAvatar).toBeNull();
    expect(result.myAvatars).toEqual([]);
  });

  it('by-qr : table introuvable → tableLabel null (le titre retombe sur le repli client)', async () => {
    const { service, positionModel, tableModel } = makeService();
    positionModel.findOne = jest.fn().mockResolvedValue(position);
    tableModel.findById = jest.fn().mockResolvedValue(null);
    const result = await service.findPositionByQr(manager, 'AbCdEfGh1234');
    expect(result.tableLabel).toBeNull();
  });

  it('by-qr : position inactive → 404 (QR révoqué)', async () => {
    const { service, positionModel } = makeService();
    positionModel.findOne = jest.fn().mockResolvedValue(null);
    await expect(service.findPositionByQr(manager, 'AbCdEfGh1234')).rejects.toThrow(NotFoundException);
    expect(positionModel.findOne).toHaveBeenCalledWith({ idQr: 'AbCdEfGh1234', isActive: true });
  });

  it('by-qr : myAvatar = l\'avatar unique du user à CE siège (myAvatars vide, projection owner)', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findOne.mockResolvedValue(position);

    const mineHere = {
      _id: AVATAR_ID,
      userId: USER_ID,
      restaurantId: RESTAURANT_ID,
      positionId: POSITION_ID,
      tableId: TABLE_ID,
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/a.png',
      status: 'online',
      isPersistant: false,
      expiresAt: new Date(Date.now() + 3600 * 1000),
      isVerified: true,
    };
    avatarModel.findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue(mineHere),
    });

    const result = await service.findPositionByQr(manager, 'AbCdEfGh1234');

    // Requête strictement bornée : propriétaire + réutilisable (plus de siège :
    // un seul avatar par utilisateur).
    const filter = avatarModel.findOne.mock.calls[0][0];
    expect(filter).toEqual({
      userId: USER_ID,
      $or: [{ isPersistant: true }, { expiresAt: { $gt: expect.any(Date) } }],
    });
    expect(filter.positionId).toBeUndefined();
    expect(avatarModel.findOne.mock.results[0].value.sort).toHaveBeenCalledWith({ createdAt: -1 });
    // Aucune lecture des avatars d'autrui / d'autres avatars.
    expect(avatarModel.find).not.toHaveBeenCalled();

    // Projection OWNER : champs privés autorisés au propriétaire uniquement.
    expect(result.myAvatar).toEqual({
      _id: AVATAR_ID,
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/a.png',
      status: 'online',
      isPersistant: false,
      expiresAt: mineHere.expiresAt,
      restaurantId: RESTAURANT_ID,
      tableId: TABLE_ID,
      positionId: POSITION_ID,
      isVerified: true,
    });
    expect(result.myAvatar).not.toHaveProperty('userId');
    expect(result.myAvatars).toEqual([]);
  });

  it('by-qr : avatar du user sur un AUTRE siège d\'un AUTRE restaurant → myAvatar null, myAvatars [avatar]', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findOne.mockResolvedValue(position);

    const elsewhere = {
      _id: AVATAR_ID,
      userId: USER_ID,
      restaurantId: new Types.ObjectId(), // autre restaurant : plus de filtre
      positionId: new Types.ObjectId(),
      tableId: OTHER_TABLE_ID,
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/a.png',
      status: 'online',
      isPersistant: true,
      isVerified: false,
    };
    avatarModel.findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue(elsewhere),
    });

    const result = await service.findPositionByQr(manager, 'AbCdEfGh1234');

    expect(result.myAvatar).toBeNull();
    expect(result.myAvatars).toHaveLength(1);
    expect(result.myAvatars[0]._id).toEqual(AVATAR_ID);
    expect(result.myAvatars[0].restaurantId).toEqual(elsewhere.restaurantId);
    // Persistant → expiresAt null dans la projection owner.
    expect(result.myAvatars[0].expiresAt).toBeNull();
    expect(result.myAvatars[0].isPersistant).toBe(true);
    expect(result.myAvatars[0]).not.toHaveProperty('userId');
    expect(avatarModel.find).not.toHaveBeenCalled();
  });

  it('by-qr : avatar persistant DÉTACHÉ (sans siège) → myAvatar null, myAvatars [avatar]', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findOne.mockResolvedValue(position);
    avatarModel.findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue({
        _id: AVATAR_ID,
        userId: USER_ID,
        restaurantId: RESTAURANT_ID,
        positionId: undefined,
        tableId: undefined,
        pseudo: 'Jean237',
        sex: 'M',
        photoUrl: '/a.png',
        status: 'online',
        isPersistant: true,
        isVerified: false,
      }),
    });

    const result = await service.findPositionByQr(manager, 'AbCdEfGh1234');

    expect(result.myAvatar).toBeNull();
    expect(result.myAvatars).toHaveLength(1);
    expect(result.myAvatars[0].positionId).toBeNull();
    expect(result.myAvatars[0].tableId).toBeNull();
  });

  it('by-qr : aucun avatar réutilisable → myAvatar null et myAvatars vide', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findOne.mockResolvedValue(position);
    avatarModel.findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue(null),
    });

    const result = await service.findPositionByQr(manager, 'AbCdEfGh1234');

    expect(result.myAvatar).toBeNull();
    expect(result.myAvatars).toEqual([]);
  });

  // ------------------------------------------------------------------
  // Résolution PUBLIQUE du QR (écran d'accueil avant connexion)
  // ------------------------------------------------------------------
  describe('findPositionByQrPublic', () => {
    const restaurantDoc = {
      _id: RESTAURANT_ID,
      name: 'Chez Mimi',
      slug: 'chez-mimi',
      status: 'active',
      logo: 'logo.png',
    };

    it('retourne { position: { _id, label }, restaurantId, restaurant } — projection minimale', async () => {
      const { service, positionModel, restaurantModel } = makeService();
      positionModel.findOne.mockResolvedValue(position);
      restaurantModel.findOne.mockResolvedValue(restaurantDoc);

      const result = await service.findPositionByQrPublic('AbCdEfGh1234');

      expect(positionModel.findOne).toHaveBeenCalledWith({ idQr: 'AbCdEfGh1234', isActive: true });
      expect(restaurantModel.findOne).toHaveBeenCalledWith(
        { _id: RESTAURANT_ID, status: 'active' },
        { name: 1, slug: 1, status: 1, logo: 1 },
      );
      expect(result.position).toEqual({ _id: String(POSITION_ID), label: 'Siège 1' });
      expect(result.restaurantId).toBe(String(RESTAURANT_ID));
      expect(result.restaurant).toEqual({
        _id: String(RESTAURANT_ID),
        name: 'Chez Mimi',
        slug: 'chez-mimi',
        status: 'active',
        logo: 'logo.png',
      });
      // Aucune donnée interne : ni idQr, ni tableId, ni restaurantId du siège.
      expect((result.position as any).idQr).toBeUndefined();
      expect((result.position as any).tableId).toBeUndefined();
    });

    it('QR inconnu ou révoqué → 404', async () => {
      const { service, positionModel } = makeService();
      positionModel.findOne.mockResolvedValue(null);

      await expect(service.findPositionByQrPublic('bad-qr')).rejects.toThrow(NotFoundException);
    });

    it('restaurant introuvable ou inactif → restaurant null (pas d\'erreur)', async () => {
      const { service, positionModel, restaurantModel } = makeService();
      positionModel.findOne.mockResolvedValue(position);
      restaurantModel.findOne.mockResolvedValue(null);

      const result = await service.findPositionByQrPublic('AbCdEfGh1234');

      expect(result.restaurant).toBeNull();
      expect(result.restaurantId).toBe(String(RESTAURANT_ID));
    });

    it('label absent → null (pas de crash)', async () => {
      const { service, positionModel, restaurantModel } = makeService();
      positionModel.findOne.mockResolvedValue({ ...position, label: undefined });
      restaurantModel.findOne.mockResolvedValue(restaurantDoc);

      const result = await service.findPositionByQrPublic('AbCdEfGh1234');

      expect(result.position.label).toBeNull();
    });
  });

  it('findTableById : id invalide → null ; id valide → table', async () => {
    const { service, tableModel } = makeService();
    expect(await service.findTableById('not-an-id')).toBeNull();
    tableModel.findById = jest.fn().mockResolvedValue(table);
    expect(await service.findTableById(String(TABLE_ID))).toEqual(table);
  });
});

describe('ChatService — avatars', () => {
  it('createAvatar : tableId dénormalisé depuis la position (positionId + tableId stockés)', async () => {
    const { service, positionModel, avatarModel, emitSpies } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    const before = Date.now();
    await service.createAvatar(manager, {
      positionId: String(POSITION_ID),
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/uploads/avatars/a.png',
    });
    const payload = (avatarModel as any).create.mock.calls[0][0];
    expect(payload.tableId).toEqual(TABLE_ID);
    expect(payload.positionId).toEqual(POSITION_ID);
    expect(payload.restaurantId).toEqual(RESTAURANT_ID);
    expect(payload.userId).toEqual(USER_ID);
    expect(payload.status).toBe('online');
    expect(payload.expiresAt).toBeInstanceOf(Date);
    expect(payload.expiresAt.getTime()).toBeGreaterThanOrEqual(before + CHAT_AVATAR_TTL_HOURS * 3600 * 1000 - 1000);
    // Émission sur la room de LA TABLE (chat partagé par table).
    expect(emitSpies.avatarJoined).toHaveBeenCalledWith(String(TABLE_ID), expect.anything());
  });

  it('createAvatar : utilisateur certifié → avatar créé vérifié (isVerified: true)', async () => {
    const { service, positionModel, avatarModel, userModel } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    // Le user lié (actor.sub) est certifié → le nouvel avatar hérite du badge.
    (userModel as any).findById = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ isVerified: true }) }),
    });
    const { avatar } = await service.createAvatar(manager, {
      positionId: String(POSITION_ID),
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/uploads/avatars/a.png',
    });
    expect((avatar as any).isVerified).toBe(true);
    expect((avatarModel as any).create.mock.calls[0][0].isVerified).toBe(true);
  });

  it('createAvatar : utilisateur non certifié → avatar non vérifié (isVerified: false)', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    // userModel.findById retombe sur null (défaut) → isVerified false.
    const { avatar } = await service.createAvatar(manager, {
      positionId: String(POSITION_ID),
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/uploads/avatars/a.png',
    });
    expect((avatar as any).isVerified).toBe(false);
    expect((avatarModel as any).create.mock.calls[0][0].isVerified).toBe(false);
  });

  it('createAvatar : position inexistante ou inactive → 404', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(null);
    await expect(
      service.createAvatar(manager, { positionId: String(POSITION_ID), pseudo: 'Jean237', sex: 'M', photoUrl: '/a.png' }),
    ).rejects.toThrow(NotFoundException);
    positionModel.findById = jest.fn().mockResolvedValue({ ...position, isActive: false });
    await expect(
      service.createAvatar(manager, { positionId: String(POSITION_ID), pseudo: 'Jean237', sex: 'M', photoUrl: '/a.png' }),
    ).rejects.toThrow(NotFoundException);
    expect(avatarModel.create).not.toHaveBeenCalled();
  });

  it('createAvatar : position active mais TABLE désactivée → 404 « Table désactivée » (m5)', async () => {
    const { service, positionModel, tableModel, avatarModel, emitSpies } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    tableModel.findById = jest.fn().mockResolvedValue({ ...table, isActive: false });
    await expect(
      service.createAvatar(manager, { positionId: String(POSITION_ID), pseudo: 'Jean237', sex: 'M', photoUrl: '/a.png' }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.createAvatar(manager, { positionId: String(POSITION_ID), pseudo: 'Jean237', sex: 'M', photoUrl: '/a.png' }),
    ).rejects.toThrow('Table désactivée');
    expect(avatarModel.create).not.toHaveBeenCalled();
    expect(emitSpies.avatarJoined).not.toHaveBeenCalled();
  });

  it('createAvatar : table de la position introuvable → 404', async () => {
    const { service, positionModel, tableModel, avatarModel } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    tableModel.findById = jest.fn().mockResolvedValue(null);
    await expect(
      service.createAvatar(manager, { positionId: String(POSITION_ID), pseudo: 'Jean237', sex: 'M', photoUrl: '/a.png' }),
    ).rejects.toThrow(NotFoundException);
    expect(avatarModel.create).not.toHaveBeenCalled();
  });

  it('createAvatar : isPersistant sans userId : 400', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    await expect(
      service.createAvatar(
        { ...manager, sub: undefined as any },
        { positionId: String(POSITION_ID), pseudo: 'Jean237', sex: 'M', photoUrl: '/a.png', isPersistant: true },
      ),
    ).rejects.toThrow(BadRequestException);
    expect(avatarModel.create).not.toHaveBeenCalled();
  });

  it('createAvatar : persistant → champ expiresAt ABSENT (jamais null)', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    await service.createAvatar(manager, {
      positionId: String(POSITION_ID),
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/a.png',
      isPersistant: true,
    });
    const payload = (avatarModel as any).create.mock.calls[0][0];
    expect('expiresAt' in payload).toBe(false);
  });

  it('createAvatar : projection publique (pas de userId/expiresAt/restaurantId)', async () => {
    const { service, positionModel } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    const { avatar, created } = await service.createAvatar(manager, {
      positionId: String(POSITION_ID),
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/a.png',
    });
    expect(created).toBe(true);
    expect(avatar).not.toHaveProperty('userId');
    expect(avatar).not.toHaveProperty('expiresAt');
    expect(avatar).not.toHaveProperty('restaurantId');
    expect(avatar).toHaveProperty('positionId', POSITION_ID);
    expect(avatar).toHaveProperty('tableId', TABLE_ID);
  });

  it('createAvatar : avatar déjà non expiré à ce siège → renvoyé tel quel (created:false, projection OWNER, aucune création)', async () => {
    const { service, positionModel, avatarModel, emitSpies } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    const existing = {
      _id: AVATAR_ID,
      userId: USER_ID,
      restaurantId: RESTAURANT_ID,
      positionId: POSITION_ID,
      tableId: TABLE_ID,
      pseudo: 'Ancien',
      sex: 'F',
      photoUrl: '/old.png',
      status: 'online',
      isPersistant: false,
      expiresAt: new Date(Date.now() + 3600 * 1000),
      isVerified: false,
    };
    avatarModel.findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue(existing),
    });

    const first = await service.createAvatar(manager, {
      positionId: String(POSITION_ID),
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/new.png',
    });
    const second = await service.createAvatar(manager, {
      positionId: String(POSITION_ID),
      pseudo: 'Autre',
      sex: 'M',
      photoUrl: '/other.png',
    });

    expect(avatarModel.create).not.toHaveBeenCalled();
    expect(emitSpies.avatarJoined).not.toHaveBeenCalled();
    expect(first.created).toBe(false);
    expect(second.created).toBe(false);
    expect(first.avatar).toEqual(second.avatar);
    expect(first.avatar).toMatchObject({
      _id: AVATAR_ID,
      pseudo: 'Ancien',
      restaurantId: RESTAURANT_ID,
      tableId: TABLE_ID,
      positionId: POSITION_ID,
      isPersistant: false,
      expiresAt: existing.expiresAt,
    });
    expect(first.avatar).not.toHaveProperty('userId');
    // Requête de réutilisation bornée au propriétaire + non expiré (sans siège).
    const filter = avatarModel.findOne.mock.calls[0][0];
    expect(filter.userId).toEqual(USER_ID);
    expect(filter.positionId).toBeUndefined();
    expect(filter.$or).toEqual([
      { isPersistant: true },
      { expiresAt: { $gt: expect.any(Date) } },
    ]);
  });

  it('createAvatar : même utilisateur, SECOND siège → le MÊME avatar est déplacé (aucune création), profil + expiration mis à jour, avatar:removed sur l\'ancienne table', async () => {
    const { service, positionModel, avatarModel, emitSpies } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);

    const owned = {
      _id: AVATAR_ID,
      userId: USER_ID,
      restaurantId: RESTAURANT_ID,
      positionId: new Types.ObjectId(), // autre siège
      tableId: OTHER_TABLE_ID, // autre table
      pseudo: 'Ancien',
      sex: 'F',
      photoUrl: '/old.png',
      status: 'offline',
      isPersistant: false,
      expiresAt: new Date(Date.now() + 3600 * 1000),
      isVerified: false,
    };
    avatarModel.findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue(owned),
    });
    avatarModel.findByIdAndUpdate = jest.fn().mockImplementation(async (_id: any, update: any) => {
      const merged: any = { ...owned, ...(update.$set || {}) };
      if (update.$unset?.expiresAt) delete merged.expiresAt;
      return merged;
    });

    const before = Date.now();
    const result = await service.createAvatar(manager, {
      positionId: String(POSITION_ID),
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/new.png',
      socialUrls: { instagram: 'https://instagram.com/jean' },
    });

    // Aucun nouveau document : c'est le même avatar qui se déplace.
    expect(avatarModel.create).not.toHaveBeenCalled();
    expect(result.created).toBe(false);

    const [updatedId, update] = avatarModel.findByIdAndUpdate.mock.calls[0];
    expect(updatedId).toEqual(AVATAR_ID);
    expect(update.$set).toMatchObject({
      restaurantId: RESTAURANT_ID,
      positionId: POSITION_ID,
      tableId: TABLE_ID,
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/new.png',
      socialUrls: { instagram: 'https://instagram.com/jean' },
      status: 'online',
      isPersistant: false,
      isVerified: false,
    });
    // Expiration rafraîchie (TTL complet depuis maintenant).
    expect(update.$set.expiresAt).toBeInstanceOf(Date);
    expect(update.$set.expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + CHAT_AVATAR_TTL_HOURS * 3600 * 1000 - 1000,
    );
    expect(update.$unset).toBeUndefined();

    // Projection OWNER du même avatar, déplacé.
    expect(result.avatar).toMatchObject({
      _id: AVATAR_ID,
      pseudo: 'Jean237',
      restaurantId: RESTAURANT_ID,
      positionId: POSITION_ID,
      tableId: TABLE_ID,
    });
    expect(result.avatar).not.toHaveProperty('userId');

    // Ancienne table prévenue, arrivée annoncée sur la nouvelle.
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(OTHER_TABLE_ID), String(AVATAR_ID));
    expect(emitSpies.avatarJoined).toHaveBeenCalledWith(String(TABLE_ID), expect.anything());
    expect(emitSpies.avatarUpdated).not.toHaveBeenCalled();

    // Nettoyage des doublons : l'avatar conservé est exclu du filtre.
    const enforceFilter = avatarModel.find.mock.calls[0][0];
    expect(enforceFilter).toEqual({ userId: USER_ID, _id: { $ne: AVATAR_ID } });
  });

  it('createAvatar : réassociation depuis un avatar persistant vers non persistant et inversement (expiresAt $unset)', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    const owned: any = {
      _id: AVATAR_ID,
      userId: USER_ID,
      restaurantId: RESTAURANT_ID,
      positionId: new Types.ObjectId(),
      tableId: OTHER_TABLE_ID,
      pseudo: 'Ancien',
      sex: 'F',
      photoUrl: '/old.png',
      status: 'online',
      isPersistant: false,
      expiresAt: new Date(Date.now() + 3600 * 1000),
      isVerified: false,
    };
    avatarModel.findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue(owned),
    });
    avatarModel.findByIdAndUpdate = jest.fn().mockImplementation(async (_id: any, update: any) => {
      const merged: any = { ...owned, ...(update.$set || {}) };
      if (update.$unset?.expiresAt) delete merged.expiresAt;
      return merged;
    });

    const result = await service.createAvatar(manager, {
      positionId: String(POSITION_ID),
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/new.png',
      isPersistant: true,
    });

    const update = avatarModel.findByIdAndUpdate.mock.calls[0][1];
    expect(update.$set.isPersistant).toBe(true);
    expect(update.$set).not.toHaveProperty('expiresAt');
    // Persistant → expiresAt null dans la projection owner.
    expect(result.avatar.expiresAt).toBeNull();
    expect(result.avatar.isPersistant).toBe(true);
  });

  it('createAvatar : deux utilisateurs DIFFÉRENTS sur le MÊME siège → deux avatars distincts (aucune interférence)', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    // Aucun des deux n'a d'avatar réutilisable.
    avatarModel.findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue(null),
    });
    avatarModel.create = jest.fn().mockImplementation(async (payload: any) => ({
      _id: new Types.ObjectId(),
      ...payload,
    }));

    const userA = { ...manager, sub: String(new Types.ObjectId()) };
    const userB = { ...manager, sub: String(new Types.ObjectId()) };
    const dto = { positionId: String(POSITION_ID), pseudo: 'Jean237', sex: 'M' as const, photoUrl: '/a.png' };

    const first = await service.createAvatar(userA, dto);
    const second = await service.createAvatar(userB, dto);

    expect(avatarModel.create).toHaveBeenCalledTimes(2);
    expect(first.created).toBe(true);
    expect(second.created).toBe(true);
    expect(first.avatar._id).not.toEqual(second.avatar._id);
    const payloads = avatarModel.create.mock.calls.map((call: any[]) => call[0]);
    expect(String(payloads[0].userId)).not.toBe(String(payloads[1].userId));
    // Même siège autorisé pour les deux (aucune unicité sur positionId).
    expect(payloads[0].positionId).toEqual(POSITION_ID);
    expect(payloads[1].positionId).toEqual(POSITION_ID);
    // Aucun nettoyage croisé : la recherche ne porte jamais sur positionId.
    expect(avatarModel.findOne.mock.calls[0][0].positionId).toBeUndefined();
  });

  it('createAvatar : avatar expiré seul → non réutilisable, nouvel avatar créé', async () => {
    const { service, positionModel, avatarModel } = makeService();
    positionModel.findById = jest.fn().mockResolvedValue(position);
    const expired = {
      _id: AVATAR_ID,
      userId: USER_ID,
      restaurantId: RESTAURANT_ID,
      positionId: POSITION_ID,
      tableId: TABLE_ID,
      isPersistant: false,
      expiresAt: new Date(Date.now() - 1000),
    };
    // Faux matcher : ne renvoie l'avatar que s'il satisfait le filtre réutilisable.
    avatarModel.findOne = jest.fn().mockImplementation((filter: any) => {
      const threshold = filter.$or.find((cond: any) => cond.expiresAt)?.expiresAt.$gt as Date;
      const reusable = expired.isPersistant || expired.expiresAt > threshold;
      return { sort: jest.fn().mockResolvedValue(reusable ? expired : null) };
    });

    const result = await service.createAvatar(manager, {
      positionId: String(POSITION_ID),
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/a.png',
    });

    expect(result.created).toBe(true);
    expect(avatarModel.create).toHaveBeenCalledTimes(1);
    expect(avatarModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('listAvatars : tableId invalide → 400 ; table introuvable → 404', async () => {
    const { service, tableModel } = makeService();
    await expect(service.listAvatars(manager, 'abc')).rejects.toThrow(BadRequestException);
    tableModel.findById = jest.fn().mockResolvedValue(null);
    await expect(service.listAvatars(manager, String(TABLE_ID))).rejects.toThrow(NotFoundException);
  });

  it('listAvatars : filtre par tableId + TTL/persistant inchangé', async () => {
    const { service, tableModel, avatarModel } = makeService();
    tableModel.findById = jest.fn().mockResolvedValue(table);
    (avatarModel as any).find = jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      then: (resolve: any) => resolve([]),
    });
    await service.listAvatars(manager, String(TABLE_ID));
    const filter = (avatarModel as any).find.mock.calls[0][0];
    expect(filter.tableId).toEqual(TABLE_ID);
    expect(filter.$or).toEqual([
      { isPersistant: true },
      { expiresAt: { $gt: expect.any(Date) } },
    ]);
  });

  it('listAvatars : projection sans userId ni expiresAt', async () => {
    const { service, tableModel, avatarModel } = makeService();
    tableModel.findById = jest.fn().mockResolvedValue(table);
    (avatarModel as any).find = jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      then: (resolve: any) =>
        resolve([
          {
            _id: AVATAR_ID,
            positionId: POSITION_ID,
            tableId: TABLE_ID,
            pseudo: 'Jean237',
            sex: 'M',
            photoUrl: '/a.png',
            status: 'online',
            socialUrls: { instagram: 'https://instagram.com/j' },
            isVerified: true,
            isPersistant: true,
            userId: USER_ID,
          },
        ]),
    });
    const result = await service.listAvatars(manager, String(TABLE_ID));
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      _id: AVATAR_ID,
      positionId: POSITION_ID,
      tableId: TABLE_ID,
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/a.png',
      status: 'online',
      socialUrls: { instagram: 'https://instagram.com/j' },
      isVerified: true,
    });
    expect(result[0]).not.toHaveProperty('userId');
    expect(result[0]).not.toHaveProperty('expiresAt');
  });

  it('listAvatarsByRestaurant : résout le nom des tables (batch) — jamais l\'ObjectId', async () => {
    const { service, tableModel, avatarModel } = makeService();
    const deletedTableId = new Types.ObjectId();
    (avatarModel as any).find = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue([
        {
          _id: AVATAR_ID,
          positionId: POSITION_ID,
          tableId: TABLE_ID,
          pseudo: 'Jean237',
          sex: 'M',
          photoUrl: '/a.png',
          status: 'online',
        },
        {
          _id: new Types.ObjectId(),
          positionId: POSITION_ID,
          tableId: deletedTableId,
          pseudo: 'Alice',
          sex: 'F',
          photoUrl: '/b.png',
          status: 'offline',
        },
      ]),
    });
    tableModel.find = jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue([{ _id: TABLE_ID, label: 'Table 3' }]),
    });

    const result = await service.listAvatarsByRestaurant(manager, String(RESTAURANT_ID));

    // Une seule requête batch, pas un populate par avatar.
    expect(tableModel.find).toHaveBeenCalledTimes(1);
    const filter = tableModel.find.mock.calls[0][0];
    expect(filter._id.$in).toEqual([String(TABLE_ID), String(deletedTableId)]);

    expect(result[0].tableLabel).toBe('Table 3');
    // Table introuvable (supprimée) : libellé null, la tableId reste la source.
    expect(result[1].tableLabel).toBeNull();
    // La projection publique reste inchangée (pas de userId/expiresAt).
    expect(result[0]).not.toHaveProperty('userId');
    expect(result[0]).not.toHaveProperty('expiresAt');
    expect(result[0].tableId).toBe(TABLE_ID);
  });

  it('listAvatarsByRestaurant : aucun avatar → aucune requête tables', async () => {
    const { service, tableModel, avatarModel } = makeService();
    (avatarModel as any).find = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue([]),
    });
    tableModel.find = jest.fn();

    const result = await service.listAvatarsByRestaurant(manager, String(RESTAURANT_ID));

    expect(result).toEqual([]);
    expect(tableModel.find).not.toHaveBeenCalled();
    await expect(service.listAvatarsByRestaurant(manager, 'abc')).rejects.toThrow(BadRequestException);
  });

  it('deleteAvatar : propriétaire → cascade messages + avatar:removed sur room table', async () => {
    const { service, avatarModel, messageModel, emitSpies } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue({
      _id: AVATAR_ID,
      tableId: TABLE_ID,
      positionId: POSITION_ID,
      userId: USER_ID,
    });
    const result = await service.deleteAvatar(manager, String(AVATAR_ID));
    expect(result.deleted).toBe(true);
    expect(messageModel.deleteMany).toHaveBeenCalledWith({
      $or: [{ fromAvatarId: AVATAR_ID }, { toAvatarId: AVATAR_ID }],
    });
    expect(avatarModel.deleteOne).toHaveBeenCalledWith({ _id: AVATAR_ID });
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(TABLE_ID), String(AVATAR_ID));
  });

  it('deleteAvatar : non propriétaire → 403, admin → autorisé', async () => {
    const { service, avatarModel } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue({
      _id: AVATAR_ID,
      tableId: TABLE_ID,
      userId: new Types.ObjectId(),
    });
    await expect(service.deleteAvatar(manager, String(AVATAR_ID))).rejects.toThrow(ForbiddenException);
    await expect(service.deleteAvatar({ ...manager, role: UserRole.ADMIN }, String(AVATAR_ID))).resolves.toBeTruthy();
  });

  it('deleteConversation : propriétaire → messages des DEUX sens + conversation:deleted', async () => {
    const { service, avatarModel, messageModel, realtime } = makeService();
    const TARGET_ID = new Types.ObjectId();
    const TARGET_TABLE_ID = new Types.ObjectId();
    (avatarModel as any).findById = jest
      .fn()
      .mockResolvedValueOnce({
        _id: AVATAR_ID,
        restaurantId: RESTAURANT_ID,
        tableId: TABLE_ID,
        userId: USER_ID,
      })
      .mockResolvedValueOnce({
        _id: TARGET_ID,
        restaurantId: RESTAURANT_ID,
        tableId: TARGET_TABLE_ID,
      });
    const emit = jest.spyOn(realtime, 'emitConversationDeleted');

    const result = await service.deleteConversation(manager, String(AVATAR_ID), String(TARGET_ID));

    expect(result).toEqual({ deleted: true, messagesDeleted: 5 });
    // Filtre strictement privé : aucune fuite vers les messages de groupe.
    expect(messageModel.deleteMany).toHaveBeenCalledWith({
      restaurantId: RESTAURANT_ID,
      $or: [
        { fromAvatarId: AVATAR_ID, toAvatarId: TARGET_ID },
        { fromAvatarId: TARGET_ID, toAvatarId: AVATAR_ID },
      ],
    });
    expect(emit).toHaveBeenCalledWith(
      String(TABLE_ID),
      String(AVATAR_ID),
      String(TARGET_TABLE_ID),
      String(TARGET_ID),
    );
  });

  it('deleteConversation : avatar d\'un autre utilisateur → 403', async () => {
    const { service, avatarModel } = makeService();
    const TARGET_ID = new Types.ObjectId();
    (avatarModel as any).findById = jest
      .fn()
      .mockResolvedValueOnce({
        _id: AVATAR_ID,
        restaurantId: RESTAURANT_ID,
        tableId: TABLE_ID,
        userId: new Types.ObjectId(),
      })
      .mockResolvedValueOnce({
        _id: TARGET_ID,
        restaurantId: RESTAURANT_ID,
        tableId: TABLE_ID,
      });

    await expect(
      service.deleteConversation(manager, String(AVATAR_ID), String(TARGET_ID)),
    ).rejects.toThrow(ForbiddenException);
  });

  it('deleteConversation : destinataire d\'un autre restaurant → 400', async () => {
    const { service, avatarModel } = makeService();
    const TARGET_ID = new Types.ObjectId();
    (avatarModel as any).findById = jest
      .fn()
      .mockResolvedValueOnce({
        _id: AVATAR_ID,
        restaurantId: RESTAURANT_ID,
        tableId: TABLE_ID,
        userId: USER_ID,
      })
      .mockResolvedValueOnce({
        _id: TARGET_ID,
        restaurantId: new Types.ObjectId(),
        tableId: TABLE_ID,
      });

    await expect(
      service.deleteConversation(manager, String(AVATAR_ID), String(TARGET_ID)),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('ChatService — claimAvatar', () => {
  function claimSetup(overrides: Record<string, any> = {}) {
    const ctx = makeService();
    ctx.positionModel.findById = jest.fn().mockResolvedValue(position);
    const avatar: any = {
      _id: AVATAR_ID,
      userId: USER_ID,
      restaurantId: RESTAURANT_ID,
      positionId: new Types.ObjectId(),
      tableId: OTHER_TABLE_ID,
      pseudo: 'Jean237',
      sex: 'M',
      photoUrl: '/a.png',
      status: 'online',
      isPersistant: true,
      isVerified: false,
      ...overrides,
    };
    ctx.avatarModel.findById = jest.fn().mockResolvedValue(avatar);
    ctx.avatarModel.findByIdAndUpdate = jest.fn().mockImplementation(async (_id: any, update: any) => ({
      ...avatar,
      ...(update.$set || {}),
    }));
    return { ...ctx, avatar };
  }

  it('succès : positionId/tableId/restaurantId mis à jour, isPersistant et expiry conservés, events joined + removed (ancienne table)', async () => {
    const { service, avatarModel, emitSpies } = claimSetup();

    const result = await service.claimAvatar(manager, String(POSITION_ID), String(AVATAR_ID));

    const update = (avatarModel as any).findByIdAndUpdate.mock.calls[0][1];
    expect(update.$set).toEqual({
      positionId: POSITION_ID,
      tableId: TABLE_ID,
      restaurantId: RESTAURANT_ID,
    });
    expect(update.$set).not.toHaveProperty('isPersistant');
    expect(update.$set).not.toHaveProperty('expiresAt');
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(OTHER_TABLE_ID), String(AVATAR_ID));
    expect(emitSpies.avatarJoined).toHaveBeenCalledWith(String(TABLE_ID), expect.anything());
    expect(result).toMatchObject({
      _id: AVATAR_ID,
      positionId: POSITION_ID,
      tableId: TABLE_ID,
      restaurantId: RESTAURANT_ID,
      isPersistant: true,
      expiresAt: null,
    });
    expect(result).not.toHaveProperty('userId');
  });

  it('succès : avatar non expiré (non persistant) conservé avec son expiresAt', async () => {
    const expiresAt = new Date(Date.now() + 3600 * 1000);
    const { service } = claimSetup({ isPersistant: false, expiresAt });

    const result = await service.claimAvatar(manager, String(POSITION_ID), String(AVATAR_ID));

    expect(result.expiresAt).toEqual(expiresAt);
    expect(result.isPersistant).toBe(false);
  });

  it('avatar d\'un autre utilisateur → 404 (pas de révélation)', async () => {
    const { service, avatarModel } = claimSetup({ userId: new Types.ObjectId() });
    await expect(service.claimAvatar(manager, String(POSITION_ID), String(AVATAR_ID))).rejects.toThrow(
      NotFoundException,
    );
    expect(avatarModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('avatar introuvable → 404', async () => {
    const { service, avatarModel } = claimSetup();
    (avatarModel as any).findById = jest.fn().mockResolvedValue(null);
    await expect(service.claimAvatar(manager, String(POSITION_ID), String(AVATAR_ID))).rejects.toThrow(
      NotFoundException,
    );
    expect(avatarModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('position introuvable ou inactive → 404', async () => {
    const { service, positionModel } = claimSetup();
    positionModel.findById = jest.fn().mockResolvedValue(null);
    await expect(service.claimAvatar(manager, String(POSITION_ID), String(AVATAR_ID))).rejects.toThrow(
      NotFoundException,
    );
    positionModel.findById = jest.fn().mockResolvedValue({ ...position, isActive: false });
    await expect(service.claimAvatar(manager, String(POSITION_ID), String(AVATAR_ID))).rejects.toThrow(
      NotFoundException,
    );
  });

  it('un siège d\'un AUTRE restaurant → avatar déplacé, restaurantId mis à jour (plus de 400)', async () => {
    const NEW_RESTAURANT_ID = new Types.ObjectId();
    const NEW_TABLE_ID = new Types.ObjectId();
    const { service, avatarModel, positionModel, emitSpies } = claimSetup();
    positionModel.findById = jest.fn().mockResolvedValue({
      ...position,
      restaurantId: NEW_RESTAURANT_ID,
      tableId: NEW_TABLE_ID,
    });

    const result = await service.claimAvatar(manager, String(POSITION_ID), String(AVATAR_ID));

    const update = avatarModel.findByIdAndUpdate.mock.calls[0][1];
    expect(update.$set).toEqual({
      positionId: POSITION_ID,
      tableId: NEW_TABLE_ID,
      restaurantId: NEW_RESTAURANT_ID,
    });
    expect(result.restaurantId).toEqual(NEW_RESTAURANT_ID);
    expect(result.tableId).toEqual(NEW_TABLE_ID);
    // L'ancienne table (autre restaurant) est prévenue, l'arrivée annoncée.
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(OTHER_TABLE_ID), String(AVATAR_ID));
    expect(emitSpies.avatarJoined).toHaveBeenCalledWith(String(NEW_TABLE_ID), expect.anything());
  });

  it('avatar expiré (non persistant) → 400', async () => {
    const { service } = claimSetup({ isPersistant: false, expiresAt: new Date(Date.now() - 1000) });
    await expect(service.claimAvatar(manager, String(POSITION_ID), String(AVATAR_ID))).rejects.toThrow(
      BadRequestException,
    );
  });

  it('plus de 409 : un doublon NON PERSISTANT au siège cible est supprimé avec ses messages, jamais l\'avatar conservé', async () => {
    const { service, avatarModel, messageModel, emitSpies } = claimSetup();
    const duplicateId = new Types.ObjectId();
    avatarModel.find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([{ _id: duplicateId, isPersistant: false, tableId: TABLE_ID }]),
      }),
    });

    const result = await service.claimAvatar(manager, String(POSITION_ID), String(AVATAR_ID));

    expect(result._id).toEqual(AVATAR_ID);
    // Scope propriétaire + exclusion de l'avatar conservé.
    expect(avatarModel.find).toHaveBeenCalledWith({ userId: USER_ID, _id: { $ne: AVATAR_ID } });
    expect(messageModel.deleteMany).toHaveBeenCalledWith({
      $or: [{ fromAvatarId: { $in: [duplicateId] } }, { toAvatarId: { $in: [duplicateId] } }],
    });
    expect(avatarModel.deleteMany).toHaveBeenCalledWith({
      _id: { $in: [duplicateId] },
      isPersistant: { $ne: true },
    });
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(TABLE_ID), String(duplicateId));
  });

  it('plus de 409 : un doublon PERSISTANT est détaché (positionId/tableId retirés), jamais supprimé', async () => {
    const { service, avatarModel, messageModel, emitSpies } = claimSetup();
    const duplicateId = new Types.ObjectId();
    avatarModel.find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([{ _id: duplicateId, isPersistant: true, tableId: TABLE_ID }]),
      }),
    });

    await service.claimAvatar(manager, String(POSITION_ID), String(AVATAR_ID));

    expect(avatarModel.updateMany).toHaveBeenCalledWith(
      { _id: { $in: [duplicateId] }, isPersistant: true },
      { $unset: { positionId: 1, tableId: 1 } },
    );
    expect(avatarModel.deleteMany).not.toHaveBeenCalled();
    expect(messageModel.deleteMany).not.toHaveBeenCalled();
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(TABLE_ID), String(duplicateId));
  });
});

describe('ChatService — enforceSingleAvatar (un seul avatar par utilisateur)', () => {
  it('supprime les doublons NON persistants (avec messages) et détache les persistants, sans jamais toucher l\'avatar conservé', async () => {
    const { service, avatarModel, messageModel, emitSpies } = makeService();
    const ephemeralId = new Types.ObjectId();
    const persistentId = new Types.ObjectId();
    avatarModel.find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          { _id: ephemeralId, isPersistant: false, tableId: TABLE_ID },
          { _id: persistentId, isPersistant: true, tableId: OTHER_TABLE_ID },
        ]),
      }),
    });

    await (service as any).enforceSingleAvatar(USER_ID, AVATAR_ID);

    // Scope : propriétaire uniquement, avatar conservé exclu.
    expect(avatarModel.find).toHaveBeenCalledWith({ userId: USER_ID, _id: { $ne: AVATAR_ID } });
    // Non persistant : messages (émis ET reçus) puis avatar supprimés.
    expect(messageModel.deleteMany).toHaveBeenCalledWith({
      $or: [{ fromAvatarId: { $in: [ephemeralId] } }, { toAvatarId: { $in: [ephemeralId] } }],
    });
    expect(avatarModel.deleteMany).toHaveBeenCalledWith({
      _id: { $in: [ephemeralId] },
      isPersistant: { $ne: true },
    });
    // Persistant : détaché, ni supprimé ni purgé de ses messages.
    expect(avatarModel.updateMany).toHaveBeenCalledWith(
      { _id: { $in: [persistentId] }, isPersistant: true },
      { $unset: { positionId: 1, tableId: 1 } },
    );
    // Émission sur la room de l'ancienne table de chaque doublon.
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(TABLE_ID), String(ephemeralId));
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(OTHER_TABLE_ID), String(persistentId));
    // L'avatar conservé n'apparaît dans aucune écriture.
    expect(avatarModel.deleteMany.mock.calls[0][0]._id.$in).not.toContain(AVATAR_ID);
    expect(avatarModel.updateMany.mock.calls[0][0]._id.$in).not.toContain(AVATAR_ID);
  });

  it('aucun autre avatar : aucune écriture, aucune émission', async () => {
    const { service, avatarModel, messageModel, emitSpies } = makeService();
    avatarModel.find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });

    await (service as any).enforceSingleAvatar(USER_ID, AVATAR_ID);

    expect(messageModel.deleteMany).not.toHaveBeenCalled();
    expect(avatarModel.deleteMany).not.toHaveBeenCalled();
    expect(avatarModel.updateMany).not.toHaveBeenCalled();
    expect(emitSpies.avatarRemoved).not.toHaveBeenCalled();
  });
});

describe('ChatService — messages (par table)', () => {
  const fromAvatar = {
    _id: AVATAR_ID,
    restaurantId: RESTAURANT_ID,
    tableId: TABLE_ID,
    positionId: POSITION_ID,
    userId: USER_ID,
  };

  it('fromAvatarId ne vous appartient pas → 403', async () => {
    const { service, avatarModel, messageModel } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue({ ...fromAvatar, userId: new Types.ObjectId() });
    await expect(
      service.createMessage(manager, { tableId: String(TABLE_ID), fromAvatarId: String(AVATAR_ID), content: 'Salut' }),
    ).rejects.toThrow(ForbiddenException);
    expect(messageModel.create).not.toHaveBeenCalled();
  });

  it('avatar émetteur introuvable → 404', async () => {
    const { service, avatarModel } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue(null);
    await expect(
      service.createMessage(manager, { tableId: String(TABLE_ID), fromAvatarId: String(AVATAR_ID), content: 'Salut' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('tableId incohérent avec la table de l\'avatar émetteur → 400', async () => {
    const { service, avatarModel, messageModel } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue(fromAvatar);
    await expect(
      service.createMessage(manager, { tableId: String(OTHER_TABLE_ID), fromAvatarId: String(AVATAR_ID), content: 'Salut' }),
    ).rejects.toThrow(BadRequestException);
    expect(messageModel.create).not.toHaveBeenCalled();
  });

  it('toAvatarId d\'une autre table → 400', async () => {
    const { service, avatarModel } = makeService();
    (avatarModel as any).findById = jest.fn().mockImplementation((id: string) => {
      if (String(id) === String(AVATAR_ID)) return Promise.resolve(fromAvatar);
      return Promise.resolve({ _id: new Types.ObjectId(), tableId: OTHER_TABLE_ID, userId: new Types.ObjectId() });
    });
    await expect(
      service.createMessage(manager, {
        tableId: String(TABLE_ID),
        fromAvatarId: String(AVATAR_ID),
        toAvatarId: String(new Types.ObjectId()),
        content: 'Salut',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('message de groupe : toAvatarId null, tableId stocké, expiresAt = +10h, message:new émis sur room table', async () => {
    const { service, avatarModel, messageModel, emitSpies } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue(fromAvatar);
    const before = Date.now();
    await service.createMessage(manager, {
      tableId: String(TABLE_ID),
      fromAvatarId: String(AVATAR_ID),
      content: 'On commande quoi ?',
    });
    const payload = (messageModel as any).create.mock.calls[0][0];
    expect(payload.toAvatarId).toBeNull();
    expect(payload.tableId).toEqual(TABLE_ID);
    expect(payload.restaurantId).toEqual(RESTAURANT_ID);
    expect(payload.expiresAt.getTime()).toBeGreaterThanOrEqual(before + CHAT_MESSAGE_TTL_HOURS * 3600 * 1000 - 1000);
    expect(emitSpies.messageNew).toHaveBeenCalledWith(String(TABLE_ID), expect.anything());
  });

  it('message privé : toAvatarId résolu (même restaurant)', async () => {
    const { service, avatarModel, messageModel } = makeService();
    const toAvatar = { _id: new Types.ObjectId(), tableId: TABLE_ID, restaurantId: RESTAURANT_ID, userId: new Types.ObjectId() };
    (avatarModel as any).findById = jest.fn().mockImplementation((id: string) => {
      if (String(id) === String(AVATAR_ID)) return Promise.resolve(fromAvatar);
      return Promise.resolve(toAvatar);
    });
    await service.createMessage(manager, {
      tableId: String(TABLE_ID),
      fromAvatarId: String(AVATAR_ID),
      toAvatarId: String(toAvatar._id),
      content: 'Salut toi',
    });
    const payload = (messageModel as any).create.mock.calls[0][0];
    expect(payload.toAvatarId).toEqual(toAvatar._id);
  });

  it('réponse avec message cité valide : replyToId stocké', async () => {
    const { service, avatarModel, messageModel } = makeService();
    const quoted = {
      _id: new Types.ObjectId(),
      restaurantId: RESTAURANT_ID,
      tableId: TABLE_ID, // même table + groupe (toAvatarId null) → visible
      toAvatarId: null,
      fromAvatarId: new Types.ObjectId(),
      expiresAt: new Date(Date.now() + 60000),
    };
    (avatarModel as any).findById = jest.fn().mockResolvedValue(fromAvatar);
    (messageModel as any).findOne = jest.fn().mockResolvedValue(quoted);
    await service.createMessage(manager, {
      tableId: String(TABLE_ID),
      fromAvatarId: String(AVATAR_ID),
      replyToId: String(quoted._id),
      content: 'Bien vu !',
    });
    const payload = (messageModel as any).create.mock.calls[0][0];
    expect(payload.replyToId).toEqual(quoted._id);
  });

  it('réponse vers un message privé dont l\'émetteur est destinataire → OK', async () => {
    const { service, avatarModel, messageModel } = makeService();
    const quotedId = new Types.ObjectId();
    const quoted = {
      _id: quotedId,
      restaurantId: RESTAURANT_ID,
      tableId: TABLE_ID,
      toAvatarId: AVATAR_ID, // l'émetteur est une partie
      fromAvatarId: new Types.ObjectId(),
      expiresAt: new Date(Date.now() + 60000),
    };
    (avatarModel as any).findById = jest.fn().mockResolvedValue(fromAvatar);
    (messageModel as any).findOne = jest.fn().mockResolvedValue(quoted);
    await service.createMessage(manager, {
      tableId: String(TABLE_ID),
      fromAvatarId: String(AVATAR_ID),
      replyToId: String(quotedId),
      content: 'Réponse privée',
    });
    const payload = (messageModel as any).create.mock.calls[0][0];
    expect(payload.replyToId).toEqual(quotedId);
  });

  it('message cité d\'un autre restaurant → 400 (aucune création)', async () => {
    const { service, avatarModel, messageModel } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue(fromAvatar);
    (messageModel as any).findOne = jest
      .fn()
      .mockResolvedValue({ _id: new Types.ObjectId(), restaurantId: new Types.ObjectId(), expiresAt: new Date(Date.now() + 60000) });
    await expect(
      service.createMessage(manager, {
        tableId: String(TABLE_ID),
        fromAvatarId: String(AVATAR_ID),
        replyToId: String(new Types.ObjectId()),
        content: 'Réponse',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(messageModel.create).not.toHaveBeenCalled();
  });

  it('message cité introuvable ou expiré → 404 (aucune création)', async () => {
    const { service, avatarModel, messageModel } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue(fromAvatar);
    (messageModel as any).findOne = jest.fn().mockResolvedValue(null);
    await expect(
      service.createMessage(manager, {
        tableId: String(TABLE_ID),
        fromAvatarId: String(AVATAR_ID),
        replyToId: String(new Types.ObjectId()),
        content: 'Réponse',
      }),
    ).rejects.toThrow(NotFoundException);
    expect(messageModel.create).not.toHaveBeenCalled();
  });

  it('message cité privé dont l\'émetteur n\'est pas partie → 400 (aucune création)', async () => {
    const { service, avatarModel, messageModel } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue(fromAvatar);
    (messageModel as any).findOne = jest.fn().mockResolvedValue({
      _id: new Types.ObjectId(),
      restaurantId: RESTAURANT_ID,
      tableId: TABLE_ID,
      toAvatarId: new Types.ObjectId(), // privé
      fromAvatarId: new Types.ObjectId(), // ni from ni to = émetteur
      expiresAt: new Date(Date.now() + 60000),
    });
    await expect(
      service.createMessage(manager, {
        tableId: String(TABLE_ID),
        fromAvatarId: String(AVATAR_ID),
        replyToId: String(new Types.ObjectId()),
        content: 'Réponse',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(messageModel.create).not.toHaveBeenCalled();
  });

  it('message cité de groupe d\'une autre table → 400 (aucune création)', async () => {
    const { service, avatarModel, messageModel } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue(fromAvatar);
    (messageModel as any).findOne = jest.fn().mockResolvedValue({
      _id: new Types.ObjectId(),
      restaurantId: RESTAURANT_ID,
      tableId: OTHER_TABLE_ID, // autre table
      toAvatarId: null, // groupe
      fromAvatarId: new Types.ObjectId(),
      expiresAt: new Date(Date.now() + 60000),
    });
    await expect(
      service.createMessage(manager, {
        tableId: String(TABLE_ID),
        fromAvatarId: String(AVATAR_ID),
        replyToId: String(new Types.ObjectId()),
        content: 'Réponse',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(messageModel.create).not.toHaveBeenCalled();
  });

  function stubMessageChain() {
    return {
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([{ _id: 'm1' }]),
      }),
      countDocuments: jest.fn().mockResolvedValue(1),
    };
  }

  it('listMessages : actor avec avatar sur la table → privés le concernant inclus via $or', async () => {
    const messageModel = stubMessageChain();
    const { service, avatarModel } = makeService({ messageModel });
    (avatarModel as any).findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue({ _id: AVATAR_ID, tableId: TABLE_ID, userId: USER_ID }),
    });
    await service.listMessages(manager, String(TABLE_ID), 1, 20);
    const filter = messageModel.find.mock.calls[0][0];
    // Nouveau filtre : $or avec group (tableId + toAvatarId:null) + privés actor (any table)
    expect(filter.$or).toEqual([
      { tableId: TABLE_ID, toAvatarId: null },
      { fromAvatarId: AVATAR_ID },
      { toAvatarId: AVATAR_ID },
    ]);
    expect(filter.tableId).toBeUndefined();
  });

  it('listMessages : actor sans avatar sur la table → messages de groupe uniquement', async () => {
    const messageModel = stubMessageChain();
    const { service, avatarModel } = makeService({ messageModel });
    (avatarModel as any).findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue(null),
    });
    await service.listMessages(manager, String(TABLE_ID));
    const filter = messageModel.find.mock.calls[0][0];
    // Sans avatar → group seulement.
    expect(filter.$or).toEqual([
      { tableId: TABLE_ID, toAvatarId: null },
    ]);
  });

  it('listMessages : perspective par défaut = avatar le plus récent de l\'actor sur la table', async () => {
    const messageModel = stubMessageChain();
    const { service, avatarModel } = makeService({ messageModel });
    (avatarModel as any).findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue({ _id: AVATAR_ID, tableId: TABLE_ID, userId: USER_ID }),
    });
    await service.listMessages(manager, String(TABLE_ID));
    expect(avatarModel.findOne).toHaveBeenCalledWith({
      tableId: new Types.ObjectId(String(TABLE_ID)),
      userId: USER_ID,
    });
  });

  it('listMessages : avatarId param owned → perspective choisie explicitement', async () => {
    const messageModel = stubMessageChain();
    const { service, avatarModel } = makeService({ messageModel });
    const otherAvatarId = new Types.ObjectId();
    (avatarModel as any).findById = jest.fn().mockResolvedValue({
      _id: otherAvatarId,
      tableId: TABLE_ID,
      userId: USER_ID,
    });
    await service.listMessages(manager, String(TABLE_ID), 1, 20, String(otherAvatarId));
    const filter = messageModel.find.mock.calls[0][0];
    // Avec avatarId précis → $or : group (tableId+toAvatarId:null) + leurs privés
    expect(filter.$or).toEqual([
      { tableId: TABLE_ID, toAvatarId: null },
      { fromAvatarId: otherAvatarId },
      { toAvatarId: otherAvatarId },
    ]);
    expect(avatarModel.findOne).not.toHaveBeenCalled();
  });

  it('listMessages : avatarId param d\'un autre utilisateur → 403', async () => {
    const { service, avatarModel } = makeService();
    const avatarId = new Types.ObjectId();
    (avatarModel as any).findById = jest.fn().mockResolvedValue({
      _id: avatarId,
      tableId: TABLE_ID,
      userId: new Types.ObjectId(),
    });
    await expect(service.listMessages(manager, String(TABLE_ID), 1, 20, String(avatarId))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('listMessages : avatarId param d\'une autre table → 400', async () => {
    const { service, avatarModel } = makeService();
    const avatarId = new Types.ObjectId();
    (avatarModel as any).findById = jest.fn().mockResolvedValue({
      _id: avatarId,
      tableId: OTHER_TABLE_ID,
      userId: USER_ID,
    });
    await expect(service.listMessages(manager, String(TABLE_ID), 1, 20, String(avatarId))).rejects.toThrow(
      BadRequestException,
    );
  });

  it('listMessages : avatarId param introuvable → 404', async () => {
    const { service, avatarModel } = makeService();
    (avatarModel as any).findById = jest.fn().mockResolvedValue(null);
    await expect(service.listMessages(manager, String(TABLE_ID), 1, 20, String(new Types.ObjectId()))).rejects.toThrow(
      NotFoundException,
    );
  });

  it('listMessages : filtre expiresAt > now, tri createdAt desc, pagination', async () => {
    const messageModel = stubMessageChain();
    const { service, avatarModel } = makeService({ messageModel });
    (avatarModel as any).findOne = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue(null),
    });
    const result = await service.listMessages(manager, String(TABLE_ID), 2, 10);
    const filter = messageModel.find.mock.calls[0][0];
    expect(filter.expiresAt).toEqual({ $gt: expect.any(Date) });
    const chain = messageModel.find.mock.results[0].value;
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(chain.skip).toHaveBeenCalledWith(10);
    expect(chain.limit).toHaveBeenCalledWith(10);
    expect(result.meta.page).toBe(2);
    expect(result.meta.total).toBe(1);
  });

  // ------------------------------------------------------------------
  // acknowledgeMessage — statuts delivered/read (messages PRIVÉS)
  // ------------------------------------------------------------------

  it('acknowledgeMessage delivered : mise à jour + notification à l\u2019expéditeur', async () => {
    const { service, messageModel, emitSpies } = makeService();
    const msgId = new Types.ObjectId();
    const fromId = new Types.ObjectId();
    (messageModel as any).findOne = jest.fn().mockResolvedValue({
      _id: msgId,
      status: 'sent',
      deliveredAt: null,
      readAt: null,
      fromAvatarId: fromId,
      tableId: TABLE_ID,
    });
    (messageModel as any).findByIdAndUpdate = jest.fn().mockImplementation(async (_id: any, update: any) => ({
      _id: msgId,
      status: 'delivered',
      deliveredAt: update.deliveredAt,
      readAt: null,
    }));
    const res = await service.acknowledgeMessage(String(AVATAR_ID), String(msgId), 'delivered');
    expect(res?.status).toBe('delivered');
    expect(res?.deliveredAt).toBeInstanceOf(Date);
    expect(emitSpies.messageStatus).toHaveBeenCalledWith(
      String(TABLE_ID),
      String(fromId),
      expect.objectContaining({ messageId: msgId, status: 'delivered' }),
    );
  });

  it('acknowledgeMessage read : passe de delivered à read + readAt; notifie', async () => {
    const { service, messageModel, emitSpies } = makeService();
    const msgId = new Types.ObjectId();
    const fromId = new Types.ObjectId();
    (messageModel as any).findOne = jest.fn().mockResolvedValue({
      _id: msgId,
      status: 'delivered',
      deliveredAt: new Date(),
      readAt: null,
      fromAvatarId: fromId,
      tableId: TABLE_ID,
    });
    (messageModel as any).findByIdAndUpdate = jest.fn().mockImplementation(async (_id: any, update: any) => ({
      _id: msgId,
      status: 'read',
      deliveredAt: update.deliveredAt ?? new Date(),
      readAt: update.readAt,
    }));
    const res = await service.acknowledgeMessage(String(AVATAR_ID), String(msgId), 'read');
    expect(res?.status).toBe('read');
    expect(res?.readAt).toBeInstanceOf(Date);
    expect(emitSpies.messageStatus).toHaveBeenCalledWith(
      String(TABLE_ID),
      String(fromId),
      expect.objectContaining({ messageId: msgId, status: 'read' }),
    );
  });

  it('acknowledgeMessage : non destinataire ou message introuvable → null, pas de mise à jour', async () => {
    const { service, messageModel, emitSpies } = makeService();
    (messageModel as any).findOne = jest.fn().mockResolvedValue(null);
    const res = await service.acknowledgeMessage(String(AVATAR_ID), String(new Types.ObjectId()), 'delivered');
    expect(res).toBeNull();
    expect(messageModel.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(emitSpies.messageStatus).not.toHaveBeenCalled();
  });

  it('acknowledgeMessage : statut déjà supérieur (read) → aucune régression', async () => {
    const { service, messageModel } = makeService();
    (messageModel as any).findOne = jest.fn().mockResolvedValue({
      _id: new Types.ObjectId(),
      status: 'read',
      deliveredAt: new Date(),
      readAt: new Date(),
      fromAvatarId: new Types.ObjectId(),
      tableId: TABLE_ID,
    });
    const res = await service.acknowledgeMessage(String(AVATAR_ID), String(new Types.ObjectId()), 'delivered');
    expect(res).toBeNull();
    expect(messageModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});

describe('ChatService — purgeExpiredAvatars (cron d\'expiration explicite)', () => {
  function stubAvatarFind(docs: any[]) {
    return jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(docs),
          }),
        }),
      }),
    });
  }

  it('lease non acquis : aucune suppression', async () => {
    const { service, avatarModel, messageModel, cronLease } = makeService();
    cronLease.acquire = jest.fn().mockResolvedValue(false);
    await service.purgeExpiredAvatars();
    expect(cronLease.acquire).toHaveBeenCalledWith('chat.avatar-expiry', 50 * 1000);
    expect(avatarModel.find).not.toHaveBeenCalled();
    expect(avatarModel.deleteMany).not.toHaveBeenCalled();
    expect(messageModel.deleteMany).not.toHaveBeenCalled();
  });

  it('avatars non persistants expirés : messages (from ET to) supprimés, avatar:removed émis, avatars supprimés, persistants jamais touchés', async () => {
    const { service, avatarModel, messageModel, emitSpies } = makeService();
    const expiredId = new Types.ObjectId();
    const expiredDetachedId = new Types.ObjectId();
    (avatarModel as any).find = stubAvatarFind([
      { _id: expiredId, tableId: TABLE_ID },
      { _id: expiredDetachedId, tableId: null },
    ]);

    await service.purgeExpiredAvatars();

    // Filtre : NON persistants uniquement, échéance atteinte, batch borné.
    const filter = (avatarModel as any).find.mock.calls[0][0];
    expect(filter).toEqual({ isPersistant: { $ne: true }, expiresAt: { $lte: expect.any(Date) } });
    const limit = (avatarModel as any).find.mock.results[0].value.select.mock.results[0].value.sort.mock.results[0].value.limit;
    expect(limit).toHaveBeenCalledWith(200);

    expect(messageModel.deleteMany).toHaveBeenCalledWith({
      $or: [
        { fromAvatarId: { $in: [expiredId, expiredDetachedId] } },
        { toAvatarId: { $in: [expiredId, expiredDetachedId] } },
      ],
    });
    // Garde-fou anti-course : jamais un avatar devenu persistant.
    expect(avatarModel.deleteMany).toHaveBeenCalledWith({
      _id: { $in: [expiredId, expiredDetachedId] },
      isPersistant: { $ne: true },
    });
    expect(emitSpies.avatarRemoved).toHaveBeenCalledTimes(1);
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(TABLE_ID), String(expiredId));
    // Annonce AVANT la suppression des avatars.
    expect(emitSpies.avatarRemoved.mock.invocationCallOrder[0]).toBeLessThan(
      avatarModel.deleteMany.mock.invocationCallOrder[0],
    );
  });

  it('aucun avatar expiré : aucune suppression, aucune émission', async () => {
    const { service, avatarModel, messageModel, emitSpies } = makeService();
    (avatarModel as any).find = stubAvatarFind([]);
    await service.purgeExpiredAvatars();
    expect(messageModel.deleteMany).not.toHaveBeenCalled();
    expect(avatarModel.deleteMany).not.toHaveBeenCalled();
    expect(emitSpies.avatarRemoved).not.toHaveBeenCalled();
  });

  it('erreur base : journalisée, jamais levée', async () => {
    const { service, avatarModel } = makeService();
    (avatarModel as any).find = jest.fn().mockImplementation(() => {
      throw new Error('db down');
    });
    await expect(service.purgeExpiredAvatars()).resolves.toBeUndefined();
  });
});

describe('ChatService — purgeExpired (cron orphelins)', () => {
  it('lease non acquis : aucune suppression', async () => {
    const { service, avatarModel, messageModel, cronLease } = makeService();
    cronLease.acquire = jest.fn().mockResolvedValue(false);
    await service.purgeExpired();
    expect(cronLease.acquire).toHaveBeenCalledWith('chat.purge', 9 * 60 * 1000);
    expect(avatarModel.deleteMany).not.toHaveBeenCalled();
    expect(messageModel.deleteMany).not.toHaveBeenCalled();
  });

  it('avatars orphelins (position supprimée) non persistants : messages purgés + avatar:removed émis, avatars valides intacts', async () => {
    const { service, avatarModel, messageModel, positionModel, emitSpies } = makeService();
    const orphanId = new Types.ObjectId();
    const aliveAvatarId = new Types.ObjectId();

    (avatarModel as any).find = jest.fn().mockImplementation((filter: any) => {
      if (filter?.positionId) {
        return {
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue([{ _id: orphanId, tableId: TABLE_ID, isPersistant: false }]),
          }),
        };
      }
      return {
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([{ _id: aliveAvatarId }]) }),
      };
    });
    // positionId référencés par les avatars : une position supprimée (orpheline).
    (avatarModel as any).distinct = jest.fn().mockResolvedValue([POSITION_ID]);
    // La position n'existe plus.
    (positionModel as any).find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });
    (messageModel as any).distinct = jest.fn().mockResolvedValue([]);

    await service.purgeExpired();

    expect(messageModel.deleteMany).toHaveBeenCalledWith({
      $or: [{ fromAvatarId: { $in: [orphanId] } }, { toAvatarId: { $in: [orphanId] } }],
    });
    expect(avatarModel.deleteMany).toHaveBeenCalledWith({
      _id: { $in: [orphanId] },
      isPersistant: { $ne: true },
    });
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(TABLE_ID), String(orphanId));
  });

  it('avatars orphelins PERSISTANTS : détachés (positionId + tableId retirés), ni supprimés ni messages purgés', async () => {
    const { service, avatarModel, messageModel, positionModel, emitSpies } = makeService();
    const persistentId = new Types.ObjectId();

    (avatarModel as any).find = jest.fn().mockImplementation((filter: any) => {
      if (filter?.positionId) {
        return {
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue([{ _id: persistentId, tableId: TABLE_ID, isPersistant: true }]),
          }),
        };
      }
      return {
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      };
    });
    (avatarModel as any).distinct = jest.fn().mockResolvedValue([POSITION_ID]);
    (positionModel as any).find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });
    (messageModel as any).distinct = jest.fn().mockResolvedValue([]);

    await service.purgeExpired();

    expect(avatarModel.updateMany).toHaveBeenCalledWith(
      { _id: { $in: [persistentId] }, isPersistant: true },
      { $unset: { positionId: 1, tableId: 1 } },
    );
    expect(avatarModel.deleteMany).not.toHaveBeenCalled();
    expect(messageModel.deleteMany).not.toHaveBeenCalled();
    expect(emitSpies.avatarRemoved).toHaveBeenCalledWith(String(TABLE_ID), String(persistentId));
  });

  it('position toujours existante : avatars intacts', async () => {
    const { service, avatarModel, messageModel, positionModel, emitSpies } = makeService();
    (avatarModel as any).find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });
    (avatarModel as any).distinct = jest.fn().mockResolvedValue([POSITION_ID]);
    (positionModel as any).find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([{ _id: POSITION_ID }]) }),
    });
    (messageModel as any).distinct = jest.fn().mockResolvedValue([]);

    await service.purgeExpired();

    expect(avatarModel.deleteMany).not.toHaveBeenCalled();
    expect(messageModel.deleteMany).not.toHaveBeenCalled();
    expect(emitSpies.avatarRemoved).not.toHaveBeenCalled();
  });

  it('messages orphelins (fromAvatarId sans avatar) : nettoyés', async () => {
    const { service, avatarModel, messageModel } = makeService();
    (avatarModel as any).find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });
    (avatarModel as any).distinct = jest.fn().mockResolvedValue([]);
    const orphanMsgId = new Types.ObjectId();
    (messageModel as any).distinct = jest.fn().mockImplementation((field: string) =>
      Promise.resolve(field === 'fromAvatarId' ? [orphanMsgId] : []),
    );

    await service.purgeExpired();

    expect(messageModel.deleteMany).toHaveBeenCalledWith({
      $or: [{ fromAvatarId: { $in: [orphanMsgId] } }, { toAvatarId: { $in: [orphanMsgId] } }],
    });
  });

  it('messages orphelins (toAvatarId sans avatar) : nettoyés aussi', async () => {
    const { service, avatarModel, messageModel } = makeService();
    (avatarModel as any).find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    });
    (avatarModel as any).distinct = jest.fn().mockResolvedValue([]);
    const orphanRecipientId = new Types.ObjectId();
    (messageModel as any).distinct = jest.fn().mockImplementation((field: string) =>
      Promise.resolve(field === 'toAvatarId' ? [orphanRecipientId] : []),
    );

    await service.purgeExpired();

    expect(messageModel.deleteMany).toHaveBeenCalledWith({
      $or: [
        { fromAvatarId: { $in: [orphanRecipientId] } },
        { toAvatarId: { $in: [orphanRecipientId] } },
      ],
    });
  });
});

describe('ChatService — migration index expiresAt', () => {
  it('index TTL présent : supprimé puis index simple recréé', async () => {
    const { service, avatarModel } = makeService();
    (avatarModel as any).collection.indexes = jest.fn().mockResolvedValue([
      { name: 'expiresAt_1', key: { expiresAt: 1 }, expireAfterSeconds: 43200 },
    ]);

    await service.ensureAvatarExpiryIndex();

    expect((avatarModel as any).collection.dropIndex).toHaveBeenCalledWith('expiresAt_1');
    expect((avatarModel as any).collection.createIndex).toHaveBeenCalledWith(
      { expiresAt: 1 },
      { name: 'expiresAt_1' },
    );
  });

  it('index simple déjà présent : rien à faire', async () => {
    const { service, avatarModel } = makeService();
    (avatarModel as any).collection.indexes = jest.fn().mockResolvedValue([
      { name: 'expiresAt_1', key: { expiresAt: 1 } },
    ]);

    await service.ensureAvatarExpiryIndex();

    expect((avatarModel as any).collection.dropIndex).not.toHaveBeenCalled();
    expect((avatarModel as any).collection.createIndex).not.toHaveBeenCalled();
  });

  it('index TTL nommé autrement : détecté par sa clé et supprimé', async () => {
    const { service, avatarModel } = makeService();
    (avatarModel as any).collection.indexes = jest.fn().mockResolvedValue([
      { name: 'avatar_ttl', key: { expiresAt: 1 }, expireAfterSeconds: 0 },
    ]);

    await service.ensureAvatarExpiryIndex();

    expect((avatarModel as any).collection.dropIndex).toHaveBeenCalledWith('avatar_ttl');
    expect((avatarModel as any).collection.createIndex).toHaveBeenCalled();
  });

  it('collection absente (NamespaceNotFound) : toléré, aucune exception', async () => {
    const { service, avatarModel } = makeService();
    const err: any = new Error('ns not found');
    err.code = 26;
    (avatarModel as any).collection.indexes = jest.fn().mockRejectedValue(err);

    await expect(service.ensureAvatarExpiryIndex()).resolves.toBeUndefined();
  });

  it('erreur inattendue : journalisée, jamais levée', async () => {
    const { service, avatarModel } = makeService();
    (avatarModel as any).collection.indexes = jest.fn().mockRejectedValue(new Error('db down'));
    await expect(service.ensureAvatarExpiryIndex()).resolves.toBeUndefined();
  });
});
