import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, SortOrder, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { User, UserDocument } from '../../database/schemas/user.schema';
import { Delivery, DeliveryDocument } from '../../database/schemas/delivery.schema';
import { ChatUser, ChatUserDocument } from '../../database/schemas/chat-user.schema';
import { ChatRealtimeService } from '../chat/chat-realtime.service';
import { UserRole } from '../../common/enums/roles.enum';
import { buildPaginationMeta, normalizePagination } from '../../common/pagination/paginate';
import { buildContainsRegex, parseBooleanQuery } from '../../common/utils/search.util';
import { buildTimeSeriesStats } from '../../common/stats/time-series-stats';
import { buildExcelExport } from '../../common/utils/excel-export.util';
import { deleteLocalUpload, deleteReplacedLocalUpload } from '../../common/utils/local-upload.util';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { UpdateUserDto } from './dto/update-user.dto';

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Delivery.name) private deliveryModel: Model<DeliveryDocument>,
    @InjectModel(ChatUser.name) private chatUserModel: Model<ChatUserDocument>,
    private readonly chatRealtime: ChatRealtimeService,
  ) {}

  private sanitizeRoleForManager(role?: UserRole) {
    const finalRole = role || UserRole.EMPLOYEE;
    if (![UserRole.EMPLOYEE, UserRole.DRIVER].includes(finalRole)) {
      throw new ForbiddenException('Manager can only assign employee or driver roles');
    }
    return finalRole;
  }

  private async hashPassword(password?: string) {
    if (!password) return undefined;
    return bcrypt.hash(password, 10);
  }

  private async assertPhoneAvailable(phone?: string, excludedUserId?: string, currentPhone?: string) {
    if (!phone) return;

    const localPhone = phone.startsWith('237') ? phone.slice(3) : phone;
    // Numéro inchangé : ne pas bloquer l'enregistrement du profil à cause d'une
    // duplication historique déjà présente en base (aucun nouveau doublon créé).
    const currentLocalPhone = currentPhone?.startsWith('237') ? currentPhone.slice(3) : currentPhone;
    if (currentLocalPhone && currentLocalPhone === localPhone) return;

    const filter: any = { phone: { $in: [localPhone, `237${localPhone}`] } };
    if (excludedUserId) filter._id = { $ne: excludedUserId };

    if (await this.userModel.exists(filter)) {
      throw new BadRequestException('Ce numéro de téléphone est déjà utilisé');
    }
  }

  private async withPhoneConflictHandling<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error: any) {
      if (error?.code === 11000 && (error?.keyPattern?.phone || error?.keyValue?.phone)) {
        throw new BadRequestException('Ce numéro de téléphone est déjà utilisé');
      }
      throw error;
    }
  }

  private disableDriverAvailabilityWhenInactive(payload: any, currentRole?: UserRole) {
    const nextRole = payload.role ?? currentRole;
    if (nextRole === UserRole.DRIVER && payload.isActive === false) {
      payload.isDriverAvailable = false;
    }
  }

  async create(dto: CreateUserDto) {
    await this.assertPhoneAvailable(dto.phone);
    const payload = {
      ...dto,
      email: dto.email.toLowerCase(),
      passwordHash: await this.hashPassword(dto.password),
    };
    delete (payload as any).password;
    this.disableDriverAvailabilityWhenInactive(payload);
    const created = await this.withPhoneConflictHandling(() => this.userModel.create(payload));
    return this.userModel.findById(created._id).select('-passwordHash');
  }

  async findAll(
    page?: number,
    limit?: number,
    filters?: {
      q?: string;
      role?: UserRole;
      isActive?: string;
      isDriverAvailable?: string;
      restaurantId?: string;
      sortBy?: string;
      sortDir?: string;
    },
  ) {
    const pagination = normalizePagination(page, limit);
    const qRegex = buildContainsRegex(filters?.q);
    const filter: any = {};
    if (filters?.role) filter.role = filters.role;
    const isActive = parseBooleanQuery(filters?.isActive);
    if (isActive !== undefined) filter.isActive = isActive;
    const isDriverAvailable = parseBooleanQuery(filters?.isDriverAvailable);
    if (isDriverAvailable !== undefined) {
      filter.isDriverAvailable = isDriverAvailable ? { $ne: false } : false;
    }
    if (filters?.restaurantId) filter.restaurantId = filters.restaurantId;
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
        .select('-passwordHash')
        .sort(this.buildSort(filters?.sortBy, filters?.sortDir))
        .skip(pagination.skip)
        .limit(pagination.limit),
      this.userModel.countDocuments(filter),
    ]);

    return {
      data,
      meta: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  private buildSort(sortBy?: string, sortDir?: string): Record<string, SortOrder> {
    const direction: SortOrder = sortDir === 'asc' ? 1 : -1;
    if (sortBy === 'name') return { firstName: direction, lastName: direction, email: direction, createdAt: -1 };
    return { createdAt: direction };
  }

  stats(period?: string, date?: string) {
    return buildTimeSeriesStats(this.userModel, period, date);
  }

  async exportExcel() {
    const users = await this.userModel
      .find()
      .select('+googleId')
      .sort({ createdAt: -1 })
      .lean();

    return buildExcelExport(
      users as unknown as Record<string, unknown>[],
      'Utilisateurs',
      [
        'passwordHash',
        'passwordResetTokenHash',
        'passwordResetExpiresAt',
        'refreshTokenVersion',
      ],
    );
  }

  findOne(id: string) {
    return this.userModel.findById(id).select('-passwordHash');
  }

  async update(id: string, dto: UpdateUserDto) {
    const existing = await this.userModel.findById(id);
    if (!existing) {
      await deleteLocalUpload(dto.profileImage);
      throw new NotFoundException('User not found');
    }
    await this.assertPhoneAvailable(dto.phone, id, existing.phone);
    const payload: any = { ...dto };
    if (dto.email) payload.email = dto.email.toLowerCase();
    if (dto.password) payload.passwordHash = await this.hashPassword(dto.password);
    delete payload.password;
    this.disableDriverAvailabilityWhenInactive(payload, existing.role);
    const user = await this.withPhoneConflictHandling(() =>
      this.userModel.findByIdAndUpdate(id, payload, { new: true }).select('-passwordHash').exec(),
    );
    if (!user) throw new NotFoundException('User not found');
    if (payload.profileImage !== undefined) await deleteReplacedLocalUpload(existing.profileImage, payload.profileImage);
    return user;
  }

  async updateForActor(actor: any, id: string, dto: UpdateUserDto) {
    if (actor.role === UserRole.ADMIN) return this.update(id, dto);
    if (String(actor.sub) !== String(id)) {
      throw new ForbiddenException('You can only update your own profile');
    }

    const payload: any = {
      firstName: dto.firstName,
      lastName: dto.lastName,
      email: dto.email ? dto.email.toLowerCase() : undefined,
      phone: dto.phone,
      profileImage: dto.profileImage,
    };
    // Objet complet (éventuellement vide) : permet aussi d'effacer tous les liens.
    if (dto.socialUrls !== undefined) payload.socialUrls = dto.socialUrls;
    if (actor.role === UserRole.DRIVER && dto.isDriverAvailable !== undefined) {
      if (dto.isDriverAvailable === true) {
        const activeDelivery = await this.deliveryModel.exists({
          driverId: new Types.ObjectId(actor.sub),
          status: { $in: ['assigned', 'picked_up', 'out_for_delivery'] },
        });
        if (activeDelivery) {
          throw new BadRequestException('Vous ne pouvez pas vous rendre disponible pendant une livraison active');
        }
      }
      payload.isDriverAvailable = dto.isDriverAvailable;
    }
    if (dto.password) payload.passwordHash = await this.hashPassword(dto.password);
    Object.keys(payload).forEach((key) => payload[key] === undefined && delete payload[key]);

    const existing = await this.userModel.findById(id);
    if (!existing) {
      await deleteLocalUpload(payload.profileImage);
      throw new NotFoundException('User not found');
    }
    await this.assertPhoneAvailable(payload.phone, id, existing.phone);
    const user = await this.withPhoneConflictHandling(() =>
      this.userModel.findByIdAndUpdate(id, payload, { new: true }).select('-passwordHash').exec(),
    );
    if (!user) throw new NotFoundException('User not found');
    if (payload.profileImage !== undefined) await deleteReplacedLocalUpload(existing.profileImage, payload.profileImage);
    return user;
  }

  remove(id: string) {
    return this.userModel.findByIdAndDelete(id);
  }

  async createEmployee(manager: any, dto: CreateEmployeeDto) {
    if (!manager.restaurantId) throw new BadRequestException('Manager must be assigned to a restaurant');

    await this.assertPhoneAvailable(dto.phone);
    const role = this.sanitizeRoleForManager(dto.role);
    const passwordHash = await this.hashPassword(dto.password);

    const created = await this.withPhoneConflictHandling(() =>
      this.userModel.create({
        firstName: dto.firstName,
        lastName: dto.lastName,
        email: dto.email.toLowerCase(),
        phone: dto.phone,
        role,
        restaurantId: manager.restaurantId,
        isActive: dto.isActive ?? true,
        isDriverAvailable: role === UserRole.DRIVER && dto.isActive === false ? false : dto.isDriverAvailable ?? true,
        passwordHash,
      }),
    );
    return this.userModel.findById(created._id).select('-passwordHash');
  }

  async findEmployees(manager: any, page?: number, limit?: number, q?: string) {
    if (!manager.restaurantId) throw new BadRequestException('Manager must be assigned to a restaurant');
    const pagination = normalizePagination(page, limit);
    const qRegex = buildContainsRegex(q);
    const filter = {
      restaurantId: manager.restaurantId,
      role: { $in: [UserRole.EMPLOYEE, UserRole.DRIVER] },
      ...(qRegex
        ? {
            $or: [
              { firstName: qRegex },
              { lastName: qRegex },
              { email: qRegex },
              { phone: qRegex },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      this.userModel
        .find(filter)
        .select('-passwordHash')
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      this.userModel.countDocuments(filter),
    ]);

    return {
      data,
      meta: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  }

  async updateEmployee(manager: any, id: string, dto: UpdateEmployeeDto) {
    if (!manager.restaurantId) throw new BadRequestException('Manager must be assigned to a restaurant');
    const employee = await this.userModel.findById(id);
    if (!employee) throw new NotFoundException('User not found');

    const isOwnedByManagerRestaurant = employee.restaurantId?.toString() === String(manager.restaurantId);
    const isEmployeeRole = [UserRole.EMPLOYEE, UserRole.DRIVER].includes(employee.role);
    if (!isOwnedByManagerRestaurant || !isEmployeeRole) {
      throw new ForbiddenException('You can only manage employees from your restaurant');
    }

    await this.assertPhoneAvailable(dto.phone, id, employee.phone);
    const payload: any = { ...dto };
    if (dto.email) payload.email = dto.email.toLowerCase();
    if (dto.password) payload.passwordHash = await this.hashPassword(dto.password);
    if (dto.role) payload.role = this.sanitizeRoleForManager(dto.role);
    delete payload.password;
    this.disableDriverAvailabilityWhenInactive(payload, employee.role);

    const updated = await this.withPhoneConflictHandling(() =>
      this.userModel.findByIdAndUpdate(id, payload, { new: true }).select('-passwordHash').exec(),
    );
    if (!updated) throw new NotFoundException('User not found');
    return updated;
  }

  async getMyProfileImage(userId: string) {
    const user = await this.userModel.findById(userId).select('profileImage');
    if (!user) throw new NotFoundException('User not found');
    return { profileImage: user.profileImage || null };
  }

  async updateMyProfileImage(userId: string, profileImage: string) {
    const existing = await this.userModel.findById(userId).select('profileImage');
    if (!existing) {
      await deleteLocalUpload(profileImage);
      throw new NotFoundException('User not found');
    }
    const user = await this.userModel.findByIdAndUpdate(
      userId,
      { profileImage },
      { new: true },
    ).select('-passwordHash');
    if (!user) throw new NotFoundException('User not found');
    await deleteReplacedLocalUpload(existing.profileImage, profileImage);
    return user;
  }

  async updateProfileImageForActor(actor: any, id: string, profileImage: string) {
    if (actor.role !== UserRole.ADMIN && String(actor.sub) !== String(id)) {
      throw new ForbiddenException('You can only update your own profile image');
    }
    return this.updateMyProfileImage(id, profileImage);
  }

  async deleteMyProfileImage(userId: string) {
    const existing = await this.userModel.findById(userId).select('profileImage');
    if (!existing) throw new NotFoundException('User not found');
    const user = await this.userModel.findByIdAndUpdate(
      userId,
      { $unset: { profileImage: 1 } },
      { new: true },
    ).select('-passwordHash');
    if (!user) throw new NotFoundException('User not found');
    await deleteLocalUpload(existing.profileImage);
    return user;
  }

  async activateUser(id: string) {
    const user = await this.userModel.findByIdAndUpdate(
      id,
      { isActive: true },
      { new: true },
    ).select('-passwordHash');
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async deactivateUser(id: string) {
    const existing = await this.userModel.findById(id).select('role');
    if (!existing) throw new NotFoundException('User not found');
    const payload: any = { isActive: false };
    this.disableDriverAvailabilityWhenInactive(payload, existing.role);
    const user = await this.userModel.findByIdAndUpdate(
      id,
      payload,
      { new: true },
    ).select('-passwordHash');
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  /** Certifie / retire la certification d'un utilisateur (admin, badge bleu).
   *  Synchronise aussi les avatars yChat liés (userId) pour propager le badge,
   *  et émet `avatar:updated` en temps réel vers chaque table concernée afin
   *  que le badge apparaisse immédiatement sur les clients connectés. */
  async setVerified(id: string, isVerified: boolean) {
    const user = await this.userModel.findByIdAndUpdate(
      id,
      { isVerified },
      { new: true },
    ).select('-passwordHash');
    if (!user) throw new NotFoundException('User not found');

    // Mise à jour des avatars yChat créés par cet utilisateur.
    await this.chatUserModel.updateMany(
      { userId: user._id },
      { $set: { isVerified: !!isVerified } },
    );

    // Temps réel : re-propagation de chaque avatar à sa table (badge immédiat).
    const avatars = await this.chatUserModel.find({ userId: user._id });
    for (const avatar of avatars) {
      const tableId = String(avatar.tableId || '');
      if (tableId) {
        this.chatRealtime.emitAvatarUpdated(tableId, avatar);
      }
    }

    return user;
  }
}
