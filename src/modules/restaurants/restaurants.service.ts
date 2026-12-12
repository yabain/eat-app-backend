import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { UserRole } from '../../common/enums/roles.enum';
import { Category, CategoryDocument } from '../../database/schemas/category.schema';
import {
  Restaurant,
  RestaurantCategorySetting,
  RestaurantDocument,
} from '../../database/schemas/restaurant.schema';
import { User, UserDocument } from '../../database/schemas/user.schema';
import { buildPaginationMeta, normalizePagination } from '../../common/pagination/paginate';
import { buildContainsRegex } from '../../common/utils/search.util';
import { deleteLocalUpload, deleteReplacedLocalUpload } from '../../common/utils/local-upload.util';
import { RESTAURANT_PUBLIC_SELECT, restaurantPublicAggregateProjection } from './restaurant-public.projection';
import { AssignManagerDto } from './dto/assign-manager.dto';
import { CreateRestaurantDto } from './dto/create-restaurant.dto';
import { UpdateRestaurantMediaDto } from './dto/update-restaurant-media.dto';
import { UpdateRestaurantDto } from './dto/update-restaurant.dto';
import { UpdateAutoWithdrawalDto } from './dto/update-auto-withdrawal.dto';
import { UpdateRestaurantCategorySettingsDto } from './dto/update-restaurant-category-settings.dto';
import {
  detectCameroonMobileMoneyOperator,
  normalizeCameroonPhone,
} from '../../common/utils/cameroon-mobile-money.util';

/**
 * Ordre effectif des catégories qui n'ont pas encore de réglage alors que le
 * restaurant en a déjà : elles restent visibles mais sont placées à la fin,
 * afin qu'une nouvelle catégorie globale n'apparaisse pas au milieu du menu.
 */
const UNCONFIGURED_CATEGORY_ORDER = 1_000_000;

@Injectable()
export class RestaurantsService {
  constructor(
    @InjectModel(Restaurant.name) private model: Model<RestaurantDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Category.name) private categoryModel: Model<CategoryDocument>,
  ) {}

  private async validateManager(managerId?: string) {
    if (!managerId) return;
    const manager = await this.userModel.findById(managerId);
    if (!manager) throw new BadRequestException('Manager user not found');
    if (manager.role !== UserRole.MANAGER) throw new BadRequestException('Assigned managerId must reference a manager user');
  }

  private populateManager(query: any) {
    return query.populate({
      path: 'managerId',
      select: 'firstName lastName email phone role isActive profileImage restaurantId isVerified',
    });
  }

  private async assertCanManageTeam(restaurantId: string, actor: any) {
    const restaurant = await this.model.findById(restaurantId);
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    if (actor.role === UserRole.ADMIN) return restaurant;
    if (actor.role !== UserRole.MANAGER || String(actor.restaurantId || '') !== restaurantId) {
      throw new ForbiddenException('You can only manage employees from your restaurant');
    }
    return restaurant;
  }

  /** Indexe les surcharges de catégories par id de catégorie. */
  private categorySettingsMap(
    settings?: RestaurantCategorySetting[] | null,
  ): Map<string, { isVisible: boolean; order: number }> {
    const map = new Map<string, { isVisible: boolean; order: number }>();
    for (const setting of settings || []) {
      if (!setting?.categoryId) continue;
      map.set(String(setting.categoryId), {
        isVisible: setting.isVisible !== false,
        order: Number(setting.order ?? 0),
      });
    }
    return map;
  }

  /**
   * Catégories actives visibles pour un restaurant, dans l'ordre configuré.
   * Route publique : aucune donnée interne du restaurant n'est exposée.
   */
  async listPublicCategories(restaurantId: string) {
    if (!Types.ObjectId.isValid(String(restaurantId || ''))) {
      throw new NotFoundException('Restaurant not found');
    }
    const restaurant = await this.model
      .findOne({ _id: restaurantId, status: 'active' })
      .select('_id categorySettings')
      .lean();
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    const categories = await this.categoryModel
      .find({ isActive: true })
      .sort({ order: 1, createdAt: 1 })
      .lean();
    const overrides = this.categorySettingsMap((restaurant as any).categorySettings);
    const hasOverrides = overrides.size > 0;

    const data = categories
      .map((category: any) => {
        const override = overrides.get(String(category._id));
        return {
          category,
          isVisible: override ? override.isVisible : true,
          order: override
            ? override.order
            : hasOverrides
              ? UNCONFIGURED_CATEGORY_ORDER + Number(category.order ?? 0)
              : Number(category.order ?? 0),
        };
      })
      .filter((entry) => entry.isVisible)
      .sort(
        (a, b) =>
          a.order - b.order ||
          String(a.category.name || '').localeCompare(String(b.category.name || '')),
      )
      .map((entry) => ({ ...entry.category, order: entry.order }));

    return { data };
  }

  /**
   * Réglages de toutes les catégories actives pour un restaurant.
   * Admin ou manager du restaurant uniquement.
   */
  async getCategorySettings(restaurantId: string, actor: any) {
    const restaurant = await this.assertCanManageTeam(restaurantId, actor);
    const categories = await this.categoryModel
      .find({ isActive: true })
      .sort({ order: 1, createdAt: 1 })
      .lean();
    const overrides = this.categorySettingsMap(restaurant.categorySettings);
    const hasOverrides = overrides.size > 0;

    const data = categories
      .map((category: any) => {
        const override = overrides.get(String(category._id));
        return {
          _id: String(category._id),
          name: category.name,
          description: category.description,
          image: category.image,
          isActive: category.isActive !== false,
          isVisible: override ? override.isVisible : true,
          order: override
            ? override.order
            : hasOverrides
              ? UNCONFIGURED_CATEGORY_ORDER + Number(category.order ?? 0)
              : Number(category.order ?? 0),
        };
      })
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

    return { restaurantId: String(restaurant._id), categories: data };
  }

  /**
   * Remplace les réglages de catégories du restaurant. L'ordre est normalisé
   * (0..n-1) afin que les montées/descentes restent cohérentes.
   */
  async updateCategorySettings(
    restaurantId: string,
    actor: any,
    dto: UpdateRestaurantCategorySettingsDto,
  ) {
    const restaurant = await this.assertCanManageTeam(restaurantId, actor);
    const items = Array.isArray(dto?.categories) ? dto.categories : [];

    const seen = new Set<string>();
    for (const item of items) {
      const id = String(item.categoryId);
      if (seen.has(id)) {
        throw new BadRequestException('Chaque catégorie ne peut être réglée qu’une seule fois');
      }
      seen.add(id);
    }

    const ids = Array.from(seen);
    const found = await this.categoryModel.find({ _id: { $in: ids } }).select('_id').lean();
    if (found.length !== ids.length) {
      throw new BadRequestException('Une ou plusieurs catégories sont introuvables');
    }

    restaurant.categorySettings = items
      .slice()
      .sort((a, b) => Number(a.order) - Number(b.order))
      .map((item, index) => ({
        categoryId: new Types.ObjectId(item.categoryId),
        isVisible: item.isVisible !== false,
        order: index,
      }));

    await restaurant.save();
    return this.getCategorySettings(restaurantId, actor);
  }

  async create(dto: CreateRestaurantDto) {
    await this.validateManager(dto.managerId);
    return this.model.create(dto);
  }

  async findAll(page?: number, limit?: number, filters?: { q?: string; status?: 'active' | 'inactive'; managerId?: string }) {
    const pagination = normalizePagination(page, limit);
    const qRegex = buildContainsRegex(filters?.q);
    const filter: any = {};
    if (filters?.status) filter.status = filters.status;
    if (filters?.managerId) filter.managerId = filters.managerId;
    if (qRegex) {
      filter.$or = [
        { name: qRegex },
        { slug: qRegex },
        { description: qRegex },
        { email: qRegex },
        { phone: qRegex },
        { phone1: qRegex },
        { phone2: qRegex },
        { localisation: qRegex },
      ];
    }
    const [data, total] = await Promise.all([
      this.populateManager(this.model.find(filter))
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      this.model.countDocuments(filter),
    ]);

    return {
      data,
      meta: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async findPublic(page?: number, limit?: number, q?: string) {
    const pagination = normalizePagination(page, limit);
    const qRegex = buildContainsRegex(q);
    const filter: any = { status: 'active' as const };
    if (qRegex) {
      filter.$or = [
        { name: qRegex },
        { slug: qRegex },
        { description: qRegex },
        { localisation: qRegex },
      ];
    }
    const [data, total] = await Promise.all([
      this.model.aggregate([
        { $match: filter },
        { $addFields: { displayOrder: { $ifNull: ['$order', 9999] } } },
        { $sort: { displayOrder: 1, createdAt: -1 } },
        { $skip: pagination.skip },
        { $limit: pagination.limit },
        {
          $lookup: {
            from: 'menuitems',
            let: { restaurantId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $eq: [
                      { $toString: '$restaurantId' },
                      { $toString: '$$restaurantId' },
                    ],
                  },
                  isActive: true,
                  isAvailable: true,
                  stock: { $gt: 0 },
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'availableMenuItems',
          },
        },
        { $addFields: { hasAvailableItems: { $gt: [{ $size: '$availableMenuItems' }, 0] } } },
        // Liste blanche : pas d'autoWithdrawal, de managerId ni d'autres champs internes.
        { $project: restaurantPublicAggregateProjection({ hasAvailableItems: 1 }) },
      ]),
      this.model.countDocuments(filter),
    ]);

    return {
      data,
      meta: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async findOne(id: string) {
    const restaurant = await this.model
      .findOne({ _id: id, status: 'active' })
      .select(RESTAURANT_PUBLIC_SELECT);
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    return restaurant;
  }

  async findOneForAdmin(id: string) {
    const restaurant = await this.populateManager(this.model.findById(id));
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    return restaurant;
  }

  async findBySlug(slug: string) {
    const restaurant = await this.model
      .findOne({ slug, status: 'active' })
      .select(RESTAURANT_PUBLIC_SELECT);
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    return restaurant;
  }

  async findForStaff(actor: any) {
    if (!actor.restaurantId) throw new ForbiddenException('No restaurant assigned');
    const restaurant = await this.populateManager(this.model.findById(actor.restaurantId));
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    return restaurant;
  }

  /**
 * Configuration du retrait automatique, réservée au manager du restaurant.
 * Le réseau et le numéro sont revalidés côté serveur (pas seulement côté UI).
 */
  async updateAutoWithdrawal(actor: any, dto: UpdateAutoWithdrawalDto) {
    if (actor?.role !== UserRole.MANAGER || !actor.restaurantId) {
      throw new ForbiddenException('Only the restaurant manager can configure automatic withdrawal');
    }

    const restaurant = await this.model.findById(actor.restaurantId);
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    const existing = restaurant.autoWithdrawal || { enabled: false };
    const enabled = Boolean(dto.enabled);
    const phone = normalizeCameroonPhone(String(dto.phone || existing.phone || ''));
    const bank = dto.accountBankCode || existing.accountBankCode;

    if (enabled) {
      if (!/^6\d{8}$/.test(phone)) {
        throw new BadRequestException('Numéro camerounais invalide (9 chiffres commençant par 6)');
      }
      if (!bank) {
        throw new BadRequestException('Choisissez Orange Money ou MTN Mobile Money');
      }
      const detected = detectCameroonMobileMoneyOperator(phone);
      if (!detected || detected !== bank) {
        throw new BadRequestException('Le numéro ne correspond pas au réseau sélectionné');
      }
    }

    restaurant.autoWithdrawal = {
      ...existing,
      enabled,
      phone: phone || undefined,
      accountBankCode: bank,
      updatedAt: new Date(),
      updatedBy: new Types.ObjectId(actor.sub),
    };
    await restaurant.save();
    return restaurant;
  }

  async update(id: string, dto: UpdateRestaurantDto, actor?: any) {
    // Aucun fichier n'est supprimé sur les chemins d'erreur : les chemins de média
    // du DTO sont fournis par le client et ne prouvent pas une appartenance.
    const existing = await this.model.findById(id);
    if (!existing) throw new NotFoundException('Restaurant not found');
    if (actor?.role === UserRole.MANAGER) {
      if (actor.restaurantId?.toString() !== id) throw new ForbiddenException('You can only edit your own restaurant');
      delete dto.managerId;
      delete dto.status;
      delete dto.order;
      delete dto.top;
    } else {
      await this.validateManager(dto.managerId);
    }
    const item = await this.model.findByIdAndUpdate(id, dto, { new: true });
    if (!item) throw new NotFoundException('Restaurant not found');
    await this.deleteReplacedMedia(existing, dto);
    return item;
  }
  async activate(id: string) {
    const item = await this.model.findByIdAndUpdate(id, { status: 'active' }, { new: true });
    if (!item) throw new NotFoundException('Restaurant not found');
    return item;
  }
  async deactivate(id: string) {
    const item = await this.model.findByIdAndUpdate(id, { status: 'inactive' }, { new: true });
    if (!item) throw new NotFoundException('Restaurant not found');
    return item;
  }

  async assignManager(id: string, dto: AssignManagerDto) {
    const restaurant = await this.model.findById(id);
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    const nextManager = await this.userModel.findById(dto.managerId);
    if (!nextManager) throw new BadRequestException('Manager user not found');
    if (![UserRole.CLIENT, UserRole.MANAGER].includes(nextManager.role)) {
      throw new BadRequestException('Only a client or manager account can become restaurant manager');
    }
    if (nextManager.isActive === false) {
      throw new BadRequestException('The selected user account is inactive');
    }
    const previousManagerId = restaurant.managerId ? String(restaurant.managerId) : '';

    if (nextManager.restaurantId && String(nextManager.restaurantId) !== id) {
      throw new BadRequestException('User is already assigned to another restaurant');
    }

    restaurant.managerId = new Types.ObjectId(dto.managerId);
    nextManager.role = UserRole.MANAGER;
    nextManager.restaurantId = new Types.ObjectId(id);
    nextManager.refreshTokenVersion = Number(nextManager.refreshTokenVersion || 0) + 1;
    await Promise.all([
      restaurant.save(),
      nextManager.save(),
      previousManagerId && previousManagerId !== dto.managerId
        ? this.userModel.updateOne(
            { _id: previousManagerId, restaurantId: restaurant._id },
            {
              $set: { restaurantId: null, role: UserRole.CLIENT },
              $inc: { refreshTokenVersion: 1 },
            },
          )
        : Promise.resolve(),
    ]);

    return this.populateManager(this.model.findById(id));
  }

  async removeManager(id: string) {
    const restaurant = await this.model.findById(id);
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    const managerId = restaurant.managerId ? String(restaurant.managerId) : '';
    if (!managerId) throw new BadRequestException('Restaurant has no assigned manager');

    restaurant.managerId = null as any;
    await Promise.all([
      restaurant.save(),
      this.userModel.updateOne(
        { _id: managerId, restaurantId: restaurant._id },
        {
          $set: { restaurantId: null, role: UserRole.CLIENT },
          $inc: { refreshTokenVersion: 1 },
        },
      ),
    ]);
    return this.populateManager(this.model.findById(id));
  }

  async listEmployees(id: string, actor: any, page?: number, limit?: number, q?: string) {
    await this.assertCanManageTeam(id, actor);
    const pagination = normalizePagination(page, limit);
    const qRegex = buildContainsRegex(q);
    const filter: any = {
      restaurantId: new Types.ObjectId(id),
      role: UserRole.EMPLOYEE,
    };
    if (qRegex) {
      filter.$or = [
        { firstName: qRegex },
        { lastName: qRegex },
        { email: qRegex },
        { phone: qRegex },
      ];
    }
    const [data, total] = await Promise.all([
      this.userModel
        .find(filter)
        .select('-passwordHash -passwordResetTokenHash -passwordResetExpiresAt -refreshTokenVersion')
        .sort({ firstName: 1, lastName: 1, email: 1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      this.userModel.countDocuments(filter),
    ]);
    return { data, meta: buildPaginationMeta(pagination.page, pagination.limit, total) };
  }

  async searchStaffCandidates(
    id: string,
    actor: any,
    kind: 'employee' | 'manager',
    q?: string,
    limit = 20,
  ) {
    await this.assertCanManageTeam(id, actor);
    if (!['employee', 'manager'].includes(kind)) {
      throw new BadRequestException('kind must be employee or manager');
    }
    if (kind === 'manager' && actor.role !== UserRole.ADMIN) {
      throw new ForbiddenException('Only admin can change the restaurant manager');
    }
    const qRegex = buildContainsRegex(q);
    const filter: any = kind === 'manager'
      ? {
          role: UserRole.CLIENT,
          isActive: { $ne: false },
          $or: [
            { restaurantId: null },
            { restaurantId: { $exists: false } },
          ],
        }
      : {
          role: { $in: [UserRole.CLIENT, UserRole.EMPLOYEE] },
          isActive: { $ne: false },
          $or: [
            { restaurantId: null },
            { restaurantId: { $exists: false } },
          ],
        };

    if (qRegex) {
      const search = [
        { firstName: qRegex },
        { lastName: qRegex },
        { email: qRegex },
        { phone: qRegex },
      ];
      if (filter.$or) {
        const availability = filter.$or;
        delete filter.$or;
        filter.$and = [{ $or: availability }, { $or: search }];
      } else {
        filter.$or = search;
      }
    }

    return this.userModel
      .find(filter)
      .select('firstName lastName email phone profileImage role restaurantId isActive isVerified')
      .sort({ firstName: 1, lastName: 1, email: 1 })
      .limit(Math.min(Math.max(Number(limit || 20), 1), 50));
  }

  async assignEmployee(id: string, userId: string, actor: any) {
    await this.assertCanManageTeam(id, actor);
    const user = await this.userModel.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    if (![UserRole.CLIENT, UserRole.EMPLOYEE].includes(user.role)) {
      throw new BadRequestException('Only a client or employee account can be assigned as restaurant employee');
    }
    if (user.restaurantId && String(user.restaurantId) !== id) {
      throw new BadRequestException('User is already assigned to another restaurant');
    }
    user.role = UserRole.EMPLOYEE;
    user.restaurantId = new Types.ObjectId(id);
    user.refreshTokenVersion = Number(user.refreshTokenVersion || 0) + 1;
    await user.save();
    return this.userModel
      .findById(user._id)
      .select('-passwordHash -passwordResetTokenHash -passwordResetExpiresAt -refreshTokenVersion');
  }

  async removeEmployee(id: string, userId: string, actor: any) {
    await this.assertCanManageTeam(id, actor);
    const user = await this.userModel.findOne({
      _id: userId,
      restaurantId: new Types.ObjectId(id),
      role: UserRole.EMPLOYEE,
    });
    if (!user) throw new NotFoundException('Restaurant employee not found');
    user.restaurantId = null as any;
    user.role = UserRole.CLIENT;
    user.refreshTokenVersion = Number(user.refreshTokenVersion || 0) + 1;
    await user.save();
    return { removed: true, userId: String(user._id) };
  }

  async updateMedia(id: string, dto: UpdateRestaurantMediaDto, actor?: any) {
    const existing = await this.model.findById(id);
    const updatePayload: any = { ...dto };
    if (dto.bannerImage && !dto.coverImage) updatePayload.coverImage = dto.bannerImage;
    // Aucun fichier n'est supprimé sur les chemins d'erreur (404 / 403) : un manager
    // pourrait sinon faire supprimer le logo d'un autre restaurant en fournissant son chemin.
    if (!existing) throw new NotFoundException('Restaurant not found');
    if (actor?.role === UserRole.MANAGER && String(actor.restaurantId || '') !== id) {
      throw new ForbiddenException('You can only edit media from your restaurant');
    }
    const item = await this.model.findByIdAndUpdate(id, updatePayload, { new: true });
    if (!item) throw new NotFoundException('Restaurant not found');
    await this.deleteReplacedMedia(existing, updatePayload);
    return item;
  }

  async remove(id: string) {
    const item = await this.model.findByIdAndDelete(id);
    if (item) {
      await Promise.all([
        deleteLocalUpload(item.logo),
        deleteLocalUpload(item.bannerImage),
        deleteLocalUpload(item.coverImage),
      ]);
    }
    return item;
  }

  /** Supprime uniquement les anciens fichiers du restaurant (déjà contrôlé) après mise à jour réussie. */
  private async deleteReplacedMedia(previous: RestaurantDocument, next: { logo?: string; bannerImage?: string; coverImage?: string }) {
    await Promise.all([
      next.logo !== undefined ? deleteReplacedLocalUpload(previous.logo, next.logo) : Promise.resolve(),
      next.bannerImage !== undefined ? deleteReplacedLocalUpload(previous.bannerImage, next.bannerImage) : Promise.resolve(),
      next.coverImage !== undefined ? deleteReplacedLocalUpload(previous.coverImage, next.coverImage) : Promise.resolve(),
    ]);
  }
}
