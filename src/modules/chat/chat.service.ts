import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { buildPaginationMeta, normalizePagination } from '../../common/pagination/paginate';
import { CronLeaseService } from '../../common/cron-lease/cron-lease.service';
import { UserRole } from '../../common/enums/roles.enum';
import { ChatMessage, ChatMessageDocument } from '../../database/schemas/chat-message.schema';
import { CHAT_MESSAGE_TTL_HOURS } from '../../database/schemas/chat-message.schema';
import { CHAT_AVATAR_TTL_HOURS, ChatUser, ChatUserDocument } from '../../database/schemas/chat-user.schema';
import { Restaurant, RestaurantDocument } from '../../database/schemas/restaurant.schema';
import { Table, TableDocument } from '../../database/schemas/table.schema';
import { User, UserDocument } from '../../database/schemas/user.schema';
import { TablePosition, TablePositionDocument } from '../../database/schemas/table-position.schema';
import { CreateChatAvatarDto } from './dto/create-chat-avatar.dto';
import { UpdateChatAvatarDto } from './dto/update-chat-avatar.dto';
import { CreateChatMessageDto } from './dto/create-chat-message.dto';
import { ChatRealtimeService } from './chat-realtime.service';

/** Nombre maximum d'avatars expirés traités par tick du cron d'expiration. */
const AVATAR_EXPIRY_BATCH_SIZE = 200;

@Injectable()
export class ChatService implements OnModuleInit {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @InjectModel(Table.name) private readonly tableModel: Model<TableDocument>,
    @InjectModel(TablePosition.name) private readonly positionModel: Model<TablePositionDocument>,
    @InjectModel(ChatUser.name) private readonly avatarModel: Model<ChatUserDocument>,
    @InjectModel(ChatMessage.name) private readonly messageModel: Model<ChatMessageDocument>,
    @InjectModel(Restaurant.name) private readonly restaurantModel: Model<RestaurantDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly realtime: ChatRealtimeService,
    private readonly cronLease: CronLeaseService,
  ) {}

  // ------------------------------------------------------------------
  // Résolution QR (surface publique du scan yChat)
  // ------------------------------------------------------------------

  /**
   * Résolution d'un QR scanné : session obligatoire (guard JwtAuthGuard côté
   * controller) mais aucun rôle requis. Position inactive → 404 (QR révoqué).
   * Le siège résolu porte sa table (`tableId`) : le yChat rejoint la room de
   * LA TABLE (chat de groupe partagé par table).
   *
   * Avatars de l'utilisateur (propriété stricte : `userId = actor.sub`,
   * un seul avatar réutilisable par utilisateur) :
   * - `myAvatar`  : son avatar réutilisable quand il est à CE siège, sinon null ;
   * - `myAvatars` : `[son avatar]` quand il est ailleurs (n'importe quel
   *   restaurant, y compris détaché sans siège), pour un rattachement via
   *   claim ; sinon `[]`. Jamais ceux d'autrui, jamais les expirés.
   *   Projection OWNER.
   */
  async findPositionByQr(actor: JwtPayload, idQr: string) {
    const position = await this.positionModel.findOne({ idQr, isActive: true });
    if (!position) throw new NotFoundException('Position introuvable');
    // Nom de la table (affichage : titre du chat de groupe dans la liste et
    // dans le chat ouvert). Champ d'affichage : projection minimale respectée.
    const table = await this.tableModel.findById(position.tableId);

    const ownerId = this.toOwnerId(actor);
    let myAvatar: any = null;
    let myAvatars: any[] = [];
    if (ownerId) {
      const owned = await this.findOwnedAvatar(ownerId, new Date());
      if (owned) {
        // Un avatar détaché (positionId absent) n'est jamais « à ce siège ».
        const atPosition =
          !!owned.positionId && String(owned.positionId) === String(position._id);
        if (atPosition) myAvatar = this.ownAvatarProjection(owned);
        else myAvatars = [this.ownAvatarProjection(owned)];
      }
    }

    return {
      position,
      tableId: String(position.tableId),
      restaurantId: String(position.restaurantId),
      tableLabel: table?.label ?? null,
      myAvatar,
      myAvatars,
    };
  }

  /**
   * Résolution PUBLIQUE d'un QR (avant authentification) : alimente l'écran
   * d'accueil yChat (logo + nom du restaurant, siège scanné) pour un visiteur
   * non connecté. Projection minimale : ni idQr, ni tableId, ni position
   * complète — uniquement de quoi afficher l'accueil. 404 si le QR est
   * inconnu ou révoqué (position inactive), même comportement que la
   * résolution authentifiée.
   */
  async findPositionByQrPublic(idQr: string) {
    const position = await this.positionModel.findOne({ idQr, isActive: true });
    if (!position) throw new NotFoundException('Position introuvable');

    // Fiche publique du restaurant : uniquement les champs d'affichage.
    // Un restaurant inactif n'est pas exposé (restaurant: null côté client).
    const restaurant = await this.restaurantModel.findOne(
      { _id: position.restaurantId, status: 'active' },
      { name: 1, slug: 1, status: 1, logo: 1 },
    );

    return {
      position: {
        _id: String(position._id),
        label: position.label ?? null,
      },
      restaurantId: String(position.restaurantId),
      restaurant: restaurant
        ? {
            _id: String(restaurant._id),
            name: restaurant.name,
            slug: restaurant.slug,
            status: restaurant.status,
            // Champ omis (plutôt que null) quand absent — la sérialisation
            // JSON le supprime et le type frontend reste `logo?: string`.
            logo: restaurant.logo || undefined,
          }
        : null,
    };
  }

  async findPositionById(id: string) {
    if (!Types.ObjectId.isValid(id)) return null;
    return this.positionModel.findById(id);
  }

  /** Table par id — utilisée par le gateway pour valider le join (existe + active). */
  async findTableById(id: string) {
    if (!Types.ObjectId.isValid(id)) return null;
    return this.tableModel.findById(id);
  }

  // ------------------------------------------------------------------
  // Avatars (ChatUser)
  // ------------------------------------------------------------------

  /**
   * Crée un avatar au siège scanné, ou RÉUTILISE celui de l'utilisateur — un
   * seul avatar réutilisable par UTILISATEUR (pas par siège : plusieurs
   * utilisateurs peuvent occuper le même siège).
   *
   * - Avatar déjà à CE siège : renvoyé tel quel (`created: false`, projection
   *   OWNER) — les champs du body ne le modifient pas.
   * - Avatar réutilisable ailleurs (autre siège, autre table, autre
   *   restaurant, ou détaché) : RÉASSOCIÉ au siège scanné (identité et messages
   *   conservés), profil mis à jour, expiration recalculée, doublons éventuels
   *   nettoyés via `enforceSingleAvatar`. `avatar:removed` sur l'ancienne
   *   table, `avatar:joined`/`avatar:updated` sur la table d'arrivée.
   * - Aucun avatar réutilisable : création (`created: true`, projection
   *   publique, comme avant).
   */
  async createAvatar(
    actor: JwtPayload,
    dto: CreateChatAvatarDto,
  ): Promise<{ avatar: any; created: boolean }> {
    const position = await this.positionModel.findById(dto.positionId);
    if (!position || !position.isActive) throw new NotFoundException('Position introuvable');

    // La table de la position doit être active : un avatar ne peut pas
    // rejoindre le chat d'une table désactivée (le QR de la position reste
    // actif mais la table est fermée) — 404, pas de révélation d'état.
    const table = await this.tableModel.findById(position.tableId);
    if (!table) throw new NotFoundException('Table introuvable');
    if (!table.isActive) throw new NotFoundException('Table désactivée');

    // isPersistant accepté SEULEMENT si userId fourni (l'endpoint est
    // authentifié : userId = actor.sub). Défensif si appelé sans session.
    const isPersistant = !!dto.isPersistant;
    if (isPersistant && !actor?.sub) throw new BadRequestException('isPersistant requiert un utilisateur authentifié');

    const now = new Date();
    const ownerId = this.toOwnerId(actor);
    if (ownerId) {
      const owned = await this.findOwnedAvatar(ownerId, now);
      if (owned) {
        // Déjà sur ce siège : renvoyé inchangé (aucune écriture, aucun event).
        if (owned.positionId && String(owned.positionId) === String(position._id)) {
          return { avatar: this.ownAvatarProjection(owned), created: false };
        }
        return this.reassociateAvatar(actor, ownerId, owned, position, dto, now);
      }
    }

    // Certification : un avatar créé par un utilisateur certifié est créé
    // vérifié (badge bleu). Vérification silencieuse : si l'utilisateur est
    // introuvable, l'avatar reste non vérifié (défaut).
    const isVerified = await this.resolveIsVerified(actor);

    const payload: any = {
      restaurantId: position.restaurantId,
      positionId: position._id,
      // Dénormalisé depuis la position : le chat de groupe est partagé PAR
      // TABLE, quel que soit le siège scanné.
      tableId: position.tableId,
      pseudo: dto.pseudo,
      sex: dto.sex,
      photoUrl: dto.photoUrl,
      status: 'online',
      isVerified,
      isPersistant,
      userId: ownerId,
      socialUrls: dto.socialUrls || {},
    };
    // Expiration : expiresAt posé UNIQUEMENT si non persistant. Champ ABSENT
    // sinon (un avatar persistant n'est jamais expiré par le cron).
    if (!isPersistant) payload.expiresAt = new Date(now.getTime() + CHAT_AVATAR_TTL_HOURS * 3600 * 1000);

    const avatar = await this.avatarModel.create(payload);
    // Projection publique : jamais userId ni expiresAt vers les clients.
    this.realtime.emitAvatarJoined(String(position.tableId), this.projectAvatar(avatar));
    return { avatar: this.projectAvatar(avatar), created: true };
  }

  /**
   * Réassocie l'avatar réutilisable de l'utilisateur au siège scanné (scan QR
   * d'une autre table / d'un autre restaurant). L'avatar garde son identité
   * (`_id`, messages) mais prend le siège, la table et le restaurant de la
   * position ; le profil (pseudo, sex, photo, socialUrls) et l'expiration
   * suivent le DTO. Les doublons historiques de l'utilisateur sont nettoyés
   * APRÈS l'écriture (jamais l'avatar conservé). Projection OWNER.
   */
  private async reassociateAvatar(
    actor: JwtPayload,
    ownerId: Types.ObjectId,
    owned: ChatUserDocument,
    position: TablePositionDocument,
    dto: CreateChatAvatarDto,
    now: Date,
  ): Promise<{ avatar: any; created: boolean }> {
    const isPersistant = !!dto.isPersistant;
    const update: any = {
      $set: {
        restaurantId: position.restaurantId,
        positionId: position._id,
        // Dénormalisé : le chat de groupe est partagé PAR TABLE.
        tableId: position.tableId,
        pseudo: dto.pseudo,
        sex: dto.sex,
        photoUrl: dto.photoUrl,
        socialUrls: dto.socialUrls || {},
        status: 'online',
        isPersistant,
        isVerified: await this.resolveIsVerified(actor),
      },
    };
    // Expiration : posée UNIQUEMENT si non persistant ; `$unset` sinon (un
    // avatar persistant ne porte jamais expiresAt).
    if (isPersistant) update.$unset = { expiresAt: 1 };
    else update.$set.expiresAt = new Date(now.getTime() + CHAT_AVATAR_TTL_HOURS * 3600 * 1000);

    const previousTableId = owned.tableId ? String(owned.tableId) : null;
    const kept = await this.avatarModel.findByIdAndUpdate(owned._id, update, { new: true });
    if (!kept) throw new NotFoundException('Avatar introuvable après mise à jour');

    // Invariant « un seul avatar par utilisateur » : les éventuels doublons
    // historiques sont supprimés (non persistants) ou détachés (persistants).
    // L'avatar conservé est exclu du filtre : il n'est jamais touché.
    await this.enforceSingleAvatar(ownerId, kept._id);

    const newTableId = String(position.tableId);
    const payload = this.projectAvatar(kept);
    if (previousTableId && previousTableId !== newTableId) {
      this.realtime.emitAvatarRemoved(previousTableId, String(kept._id));
    }
    if (previousTableId === newTableId) {
      // Même table : simple mise à jour du profil dans la room.
      this.realtime.emitAvatarUpdated(newTableId, payload);
    } else {
      // Nouvelle table (ou avatar détaché) : présence annoncée à l'arrivée.
      this.realtime.emitAvatarJoined(newTableId, payload);
    }
    return { avatar: this.ownAvatarProjection(kept), created: false };
  }

  /**
   * Rattache un avatar PERSISTANT (ou non expiré) de l'utilisateur à un siège
   * (POST /chat/positions/:positionId/claim-avatar) — y compris un siège d'un
   * AUTRE restaurant (l'avatar suit la position : restaurantId mis à jour).
   *
   * Effet : positionId + tableId (du siège) + restaurantId posés ; isPersistant
   * et expiresAt inchangés ; messages conservés. Émissions : `avatar:joined`
   * sur la table d'arrivée, et `avatar:removed` sur l'ancienne table si elle
   * diffère (avatar détaché inclus : aucune émission d'ancienne table).
   *
   * Refus : 404 position/table inactive ou avatar non possédé ; 400 avatar
   * expiré. Plus de restriction de restaurant ni de 409 : les doublons
   * historiques du même utilisateur au siège cible sont nettoyés par
   * `enforceSingleAvatar` (supprimés ou détachés), jamais un avatar d'autrui.
   */
  async claimAvatar(actor: JwtPayload, positionId: string, avatarId: string) {
    if (!Types.ObjectId.isValid(positionId)) throw new BadRequestException('positionId invalide');
    if (!Types.ObjectId.isValid(avatarId)) throw new BadRequestException('avatarId invalide');

    const position = await this.positionModel.findById(positionId);
    if (!position || !position.isActive) throw new NotFoundException('Position introuvable');
    const table = await this.tableModel.findById(position.tableId);
    if (!table || !table.isActive) throw new NotFoundException('Table introuvable');

    // Propriété stricte : l'avatar doit appartenir à l'actor. Introuvable ET
    // « pas à moi » répondent pareil (404, pas de révélation d'existence).
    const ownerId = this.toOwnerId(actor);
    const avatar = await this.avatarModel.findById(avatarId);
    if (!avatar || !ownerId || !avatar.userId || String(avatar.userId) !== String(ownerId)) {
      throw new NotFoundException('Avatar introuvable');
    }

    const now = new Date();
    const reusable = avatar.isPersistant || (avatar.expiresAt && avatar.expiresAt > now);
    if (!reusable) throw new BadRequestException('Avatar expiré');

    const previousTableId = avatar.tableId ? String(avatar.tableId) : null;
    const updated = await this.avatarModel.findByIdAndUpdate(
      avatar._id,
      {
        $set: {
          positionId: position._id,
          tableId: position.tableId,
          restaurantId: position.restaurantId,
        },
      },
      { new: true },
    );
    if (!updated) throw new NotFoundException('Avatar introuvable après mise à jour');

    // Invariant « un seul avatar par utilisateur » : un doublon historique au
    // siège cible est supprimé (non persistant) ou détaché (persistant).
    await this.enforceSingleAvatar(ownerId, avatar._id);

    const newTableId = String(position.tableId);
    if (previousTableId && previousTableId !== newTableId) {
      this.realtime.emitAvatarRemoved(previousTableId, String(avatar._id));
    }
    this.realtime.emitAvatarJoined(newTableId, this.projectAvatar(updated));
    return this.ownAvatarProjection(updated);
  }

  /**
   * Avatars non expirés d'une TABLE (toutes positions confondues — la barre
   * « Ma table » liste les avatars de la table entière). Validation légère
   * que la table existe (404) — pas de scoping par rôle (endpoint session
   * yChat). Filtre TTL/persistant inchangé.
   */
  async listAvatars(actor: JwtPayload, tableId: string) {
    if (!Types.ObjectId.isValid(tableId)) throw new BadRequestException('tableId invalide');
    const table = await this.tableModel.findById(tableId);
    if (!table) throw new NotFoundException('Table introuvable');
    const now = new Date();
    const avatars = await this.avatarModel
      .find({
        tableId: table._id,
        $or: [{ isPersistant: true }, { expiresAt: { $gt: now } }],
      })
      .sort({ createdAt: -1 });
    return avatars.map((avatar) => this.projectAvatar(avatar));
  }

  /**
   * Avatars non expirés d'un RESTAURANT (toutes tables confondues) —
   * utilisé pour le bouton « Parcourir » (liste complète des avatars
   * connectés du restaurant). Pas de validation de table (scope restaurant).
   * Un avatar persistant DÉTACHÉ (sans table) n'est pas « connecté » : exclu.
   */
  async listAvatarsByRestaurant(actor: JwtPayload, restaurantId: string) {
    if (!Types.ObjectId.isValid(restaurantId)) throw new BadRequestException('restaurantId invalide');
    const now = new Date();
    const avatars = await this.avatarModel
      .find({
        restaurantId: new Types.ObjectId(restaurantId),
        tableId: { $ne: null },
        $or: [{ isPersistant: true }, { expiresAt: { $gt: now } }],
      })
      .sort({ createdAt: -1 });
    // L'avatar ne porte que `tableId` (ObjectId) : l'annuaire « Parcourir »
    // affiche le NOM de la table. Résolution en UNE requête batch (pas de
    // populate par avatar) ; les libellés restent à jour même si la table
    // a été renommée depuis la création de l'avatar.
    const tableIds = Array.from(
      new Set(avatars.map((avatar) => (avatar.tableId ? String(avatar.tableId) : '')).filter(Boolean)),
    );
    const tables: any[] = tableIds.length
      ? await this.tableModel.find({ _id: { $in: tableIds } }, { label: 1 }).lean()
      : [];
    const labels = new Map<string, string | null>(
      tables.map((table) => [String(table._id), table.label || null]),
    );
    return avatars.map((avatar) => ({
      ...this.projectAvatar(avatar),
      tableLabel: avatar.tableId ? labels.get(String(avatar.tableId)) ?? null : null,
    }));
  }

  /**
   * Avatar par id — utilisé par le gateway pour valider l'association
   * socket ⇄ avatar au join (existence, appartenance à la table,
   * propriété par l'utilisateur du token). Jamais exposé tel quel : la
   * projection publique est appliquée par l'appelant.
   */
  async findAvatarById(id: string) {
    if (!Types.ObjectId.isValid(id)) return null;
    return this.avatarModel.findById(id);
  }

  async deleteAvatar(actor: JwtPayload, id: string) {
    const avatar = await this.avatarModel.findById(id);
    if (!avatar) throw new NotFoundException('Avatar introuvable');

    const isOwner = avatar.userId && String(avatar.userId) === actor.sub;
    if (!isOwner && actor.role !== UserRole.ADMIN) {
      throw new ForbiddenException('Seul le propriétaire de l\'avatar peut le supprimer');
    }

    // Un avatar persistant détaché (position/table supprimée) n'a plus de
    // room de table : aucune émission dans ce cas.
    const tableId = avatar.tableId ? String(avatar.tableId) : null;
    // Cascade immédiate : messages émis et reçus par l'avatar.
    const messages = await this.messageModel.deleteMany({
      $or: [{ fromAvatarId: avatar._id }, { toAvatarId: avatar._id }],
    });
    await this.avatarModel.deleteOne({ _id: avatar._id });
    if (tableId) this.realtime.emitAvatarRemoved(tableId, String(avatar._id));
    return { deleted: true, messagesDeleted: messages.deletedCount || 0 };
  }

  /**
   * Supprime TOUTE une conversation privée (les deux sens) entre l'avatar de
   * l'actor et un avatar destinataire — bouton « Mettre le feu aux poudres ».
   *
   * Sécurité : l'avatar émetteur doit appartenir à l'actor (même règle que
   * `createMessage`), et le destinataire doit être du même restaurant
   * (mêmes règles que l'envoi d'un DM). Les messages de groupe ne sont
   * JAMAIS touchés : le filtre ne cible que les paires (from, to).
   *
   * Temps réel : `conversation:deleted` est émis aux deux rooms d'avatar
   * pour que l'autre participant efface aussi le fil immédiatement.
   */
  async deleteConversation(actor: JwtPayload, avatarId: string, targetAvatarId: string) {
    if (!Types.ObjectId.isValid(avatarId) || !Types.ObjectId.isValid(targetAvatarId)) {
      throw new BadRequestException('Identifiants invalides');
    }
    if (String(avatarId) === String(targetAvatarId)) {
      throw new BadRequestException('Conversation invalide');
    }

    const [avatar, target] = await Promise.all([
      this.avatarModel.findById(avatarId),
      this.avatarModel.findById(targetAvatarId),
    ]);
    if (!avatar) throw new NotFoundException('Avatar introuvable');
    if (!target) throw new NotFoundException('Avatar destinataire introuvable');

    // Propriété : l'avatar doit appartenir à l'actor (un avatar non lié à un
    // compte — userId null — ne peut pas être piloté via cette route).
    if (!avatar.userId || String(avatar.userId) !== actor.sub) {
      throw new ForbiddenException('Cet avatar ne vous appartient pas');
    }
    if (String(target.restaurantId) !== String(avatar.restaurantId)) {
      throw new BadRequestException('L\'avatar destinataire n\'appartient pas au même restaurant');
    }

    // Filtre strictement privé : (moi → lui) OU (lui → moi). Aucun message de
    // groupe (toAvatarId null) ne correspond.
    const deleted = await this.messageModel.deleteMany({
      restaurantId: avatar.restaurantId,
      $or: [
        { fromAvatarId: avatar._id, toAvatarId: target._id },
        { fromAvatarId: target._id, toAvatarId: avatar._id },
      ],
    });

    this.realtime.emitConversationDeleted(
      String(avatar.tableId),
      String(avatar._id),
      String(target.tableId),
      String(target._id),
    );

    return { deleted: true, messagesDeleted: deleted.deletedCount || 0 };
  }

  /**
   * Mettre à jour un avatar existant (session requise, owner ou admin).
   * Met à jour EN PLACE les champs fournis uniquement (partial update).
   * - `isPersistant` : si fourni, bascule ; sinon conserve la valeur actuelle.
   * - `expiresAt` : N'EST PAS recalculé sauf si `isPersistant` change explicitement.
   * - `socialUrls` : merge si fourni, conserve l'existant sinon.
   * Diffuse `avatar:updated` via Socket.io.
   */
  async updateAvatar(actor: JwtPayload, id: string, dto: UpdateChatAvatarDto) {
    const avatar = await this.avatarModel.findById(id);
    if (!avatar) throw new NotFoundException('Avatar introuvable');

    // Propriété : l'avatar appartient à l'actor (ou l'actor est admin).
    const isOwner = avatar.userId && String(avatar.userId) === actor.sub;
    if (!isOwner && actor.role !== UserRole.ADMIN) {
      throw new ForbiddenException('Seul le propriétaire de l\'avatar peut le modifier');
    }

    // Détermine si isPersistant est explicitement fourni.
    const isPersistantProvided = dto.isPersistant !== undefined;
    const newIsPersistant = isPersistantProvided ? dto.isPersistant : avatar.isPersistant;

    // Construction de l'objet de mise à jour partiel.
    const update: any = {};

    if (dto.pseudo !== undefined) update.pseudo = dto.pseudo;
    if (dto.sex !== undefined) update.sex = dto.sex;
    if (dto.photoUrl !== undefined) update.photoUrl = dto.photoUrl;
    if (dto.socialUrls !== undefined) update.socialUrls = dto.socialUrls;
    if (isPersistantProvided) update.isPersistant = newIsPersistant;

    // TTL : on NE recalcule expiresAt QUE si isPersistant change explicitement.
    // Sinon on garde l'ancien expiresAt (inchangé).
    if (isPersistantProvided) {
      if (newIsPersistant) {
        update.$unset = { expiresAt: 1 }; // persistant → pas d'expiration
      } else {
        update.expiresAt = new Date(Date.now() + CHAT_AVATAR_TTL_HOURS * 3600 * 1000); // non persistant → TTL 12h
      }
    }
    // Si isPersistant N'EST PAS fourni → expiresAt inchangé (ni $set, ni $unset).

    const updated = await this.avatarModel.findByIdAndUpdate(id, update, { new: true });
    if (!updated) throw new NotFoundException('Avatar introuvable après mise à jour');

    this.realtime.emitAvatarUpdated(String(updated.tableId), this.projectAvatar(updated));
    return this.projectAvatar(updated);
  }

  // ------------------------------------------------------------------
  // Messages
  // ------------------------------------------------------------------

  async createMessage(actor: JwtPayload, dto: CreateChatMessageDto) {
    const fromAvatar = await this.avatarModel.findById(dto.fromAvatarId);
    if (!fromAvatar) throw new NotFoundException('Avatar émetteur introuvable');
    // L'avatar émetteur doit appartenir à l'actor (un avatar créé par un
    // utilisateur authentifié porte son userId).
    if (!fromAvatar.userId || String(fromAvatar.userId) !== actor.sub) {
      throw new ForbiddenException('Cet avatar ne vous appartient pas');
    }
    // Cohérence tableId : le frontend envoie la table affichée ; on refuse
    // toute divergence avec la table réelle de l'avatar émetteur.
    if (String(dto.tableId) !== String(fromAvatar.tableId)) {
      throw new BadRequestException('tableId incohérent avec l\'avatar émetteur');
    }

    let toAvatarId: Types.ObjectId | null = null;
    if (dto.toAvatarId) {
      const toAvatar = await this.avatarModel.findById(dto.toAvatarId);
      if (!toAvatar) throw new NotFoundException('Avatar destinataire introuvable');
      // DMs autorisés au niveau RESTAURANT (pas seulement même table).
      if (String(toAvatar.restaurantId) !== String(fromAvatar.restaurantId)) {
        throw new BadRequestException('L\'avatar destinataire n\'appartient pas au même restaurant');
      }
      toAvatarId = toAvatar._id;
    }

    // Message cité (réponse type WhatsApp) : doit exister, non expiré, du même
    // restaurant ET visible par l'émetteur. La visibilité suit la même règle
    // que `listMessages` : un message de groupe est visible s'il est de la MÊME
    // table ; un message privé n'est citable que par ses deux parties (from/to).
    let replyToId: Types.ObjectId | null = null;
    if (dto.replyToId) {
      const quoted = await this.messageModel.findOne({
        _id: dto.replyToId,
        expiresAt: { $gt: new Date() },
      });
      if (!quoted) throw new NotFoundException('Message cité introuvable');
      if (String(quoted.restaurantId) !== String(fromAvatar.restaurantId)) {
        throw new BadRequestException('Le message cité n\'appartient pas au même restaurant');
      }
      const isGroup = !quoted.toAvatarId;
      const sameTable = String(quoted.tableId) === String(fromAvatar.tableId);
      const isParty =
        String(quoted.fromAvatarId) === String(fromAvatar._id) ||
        String(quoted.toAvatarId) === String(fromAvatar._id);
      if (!(isGroup ? sameTable : isParty)) {
        throw new BadRequestException('Le message cité n\'est pas visible par l\'émetteur');
      }
      replyToId = quoted._id;
    }

    const tableId = String(fromAvatar.tableId);
    const message = await this.messageModel.create({
      restaurantId: fromAvatar.restaurantId,
      tableId: fromAvatar.tableId,
      fromAvatarId: fromAvatar._id,
      toAvatarId,
      replyToId,
      content: dto.content,
      expiresAt: new Date(Date.now() + CHAT_MESSAGE_TTL_HOURS * 3600 * 1000),
    });
    // Émission temps réel : room de la table de l'expéditeur pour le groupe,
    // rooms des deux avatars (chacun dans sa table) pour un privé.
    if (message.toAvatarId) {
      const fromTableId = String(fromAvatar.tableId);
      const toAvatar = await this.avatarModel.findById(message.toAvatarId);
      if (toAvatar) {
        const toTableId = String(toAvatar.tableId);
        this.realtime.emitPrivateMessage(fromTableId, message, toTableId);
      }
    } else {
      this.realtime.emitMessageNew(tableId, message);
    }
    return message;
  }

  /**
   * Accusé de réception/lecture (messages PRIVÉS uniquement) :
   * - `delivered` : le destinataire a reçu le message ;
   * - `read`      : le destinataire a ouvert le fil.
   * L'expéditeur (avatar émetteur) est notifié via la room de son avatar.
   * Retourne le message mis à jour (avec statut + timestamps) ou null s'il n'a
   * pas besoin d'être mis à jour (statut déjà supérieur ou égal).
   */
  async acknowledgeMessage(avatarId: string, messageId: string, status: 'delivered' | 'read') {
    if (!Types.ObjectId.isValid(avatarId) || !Types.ObjectId.isValid(messageId)) {
      throw new BadRequestException('Identifiants invalides');
    }
    const message = await this.messageModel.findOne({
      _id: messageId,
      toAvatarId: avatarId, // SEUL le destinataire peut accuser réception.
      expiresAt: { $gt: new Date() },
    });
    if (!message) return null;

    const rank = { sent: 0, delivered: 1, read: 2 } as const;
    if (rank[status] <= rank[message.status]) return null; // déjà à jour ou supérieur

    const now = new Date();
    const update: any = { status };
    if (status === 'delivered') update.deliveredAt = now;
    if (status === 'read') {
      update.readAt = now;
      // La livraison implique la lecture : si le destinataire lit sans avoir
      // vérifié la livraison, on garantit quand même le champ.
      if (!message.deliveredAt) update.deliveredAt = now;
    }

    const updated = await this.messageModel.findByIdAndUpdate(message._id, update, { new: true });
    if (!updated) return null;

    const fromAvatarId = String(message.fromAvatarId);
    const fromTableId = String(message.tableId);
    // Notifie l'expéditeur dans sa room avatar (le privé peut être cross-table).
    this.realtime.emitMessageStatus(fromTableId, fromAvatarId, {
      messageId: message._id,
      status: updated.status,
      deliveredAt: updated.deliveredAt ?? null,
      readAt: updated.readAt ?? null,
    });
    return updated;
  }

  /**
   * Liste des messages d'une TABLE (toutes positions confondues), filtrée par
   * la perspective de l'actor :
   * - message de groupe (toAvatarId null) : visible par tous ;
   * - message privé : visible SEULEMENT par les avatars concernés
   *   (fromAvatarId ou toAvatarId = avatar de l'actor).
   * Perspective = avatar de l'actor sur la table : `avatarId` validé
   * (appartient à l'actor) sinon l'avatar le plus récent de l'actor sur la
   * table. Sans avatar sur la table → messages de groupe uniquement.
   */
  async listMessages(actor: JwtPayload, tableId: string, page?: number, limit?: number, avatarId?: string) {
    if (!Types.ObjectId.isValid(tableId)) throw new BadRequestException('tableId invalide');
    const pagination = normalizePagination(page, limit);

    let actorAvatarId: Types.ObjectId | null = null;
    if (avatarId) {
      if (!Types.ObjectId.isValid(avatarId)) throw new BadRequestException('avatarId invalide');
      const avatar = await this.avatarModel.findById(avatarId);
      if (!avatar) throw new NotFoundException('Avatar introuvable');
      if (String(avatar.tableId) !== tableId) {
        throw new BadRequestException('Avatar hors de cette table');
      }
      if (!avatar.userId || String(avatar.userId) !== actor.sub) {
        throw new ForbiddenException('Cet avatar ne vous appartient pas');
      }
      actorAvatarId = avatar._id;
    } else {
      // Perspective par défaut : l'avatar le plus récent de l'actor sur la
      // table (un utilisateur peut avoir plusieurs avatars).
      const avatar = await this.avatarModel
        .findOne({ tableId: new Types.ObjectId(tableId), userId: new Types.ObjectId(actor.sub) })
        .sort({ createdAt: -1 });
      actorAvatarId = avatar?._id ?? null;
    }

    // Group messages of this table (toAvatarId null) PLUS all private messages
    // of the actor (sender or recipient, any table). On combine avec un OR ;
    // l'acteur sans avatar sur la table ne voit que le groupe (pas les privés
    // d'autrui).
    const orConditions: any[] = [{ tableId: new Types.ObjectId(tableId), toAvatarId: null }];
    if (actorAvatarId) {
      orConditions.push({ fromAvatarId: actorAvatarId });
      orConditions.push({ toAvatarId: actorAvatarId });
    }
    const filter: any = {
      $or: orConditions,
      // Double protection avec l'index TTL : les messages expirés ne sont
      // jamais servis même si le TTL Mongo traîne.
      expiresAt: { $gt: new Date() },
    };
    const [data, total] = await Promise.all([
      this.messageModel.find(filter).sort({ createdAt: -1 }).skip(pagination.skip).limit(pagination.limit),
      this.messageModel.countDocuments(filter),
    ]);
    return { data, meta: buildPaginationMeta(pagination.page, pagination.limit, total) };
  }

  // ------------------------------------------------------------------
  // Migration de boot : index TTL des avatars
  // ------------------------------------------------------------------

  async onModuleInit(): Promise<void> {
    await this.ensureAvatarExpiryIndex();
  }

  /**
   * Migration (boot, idempotente) : l'index TTL `expiresAt` (expireAfterSeconds)
   * supprimait les avatars SANS leurs messages et SANS événement socket. Il est
   * remplacé par un index simple, de même clé et de même nom `expiresAt_1`.
   * - index TTL présent → supprimé puis recréé en simple ;
   * - index simple présent → rien ; absent → créé ;
   * - collection absente (code 26) → rien à migrer.
   * Erreurs journalisées, jamais levées (le boot ne doit pas échouer ici).
   */
  async ensureAvatarExpiryIndex(): Promise<void> {
    const name = 'expiresAt_1';
    try {
      const indexes: any[] = await this.avatarModel.collection.indexes();
      const isExpiresAtKey = (index: any) => JSON.stringify(index?.key) === JSON.stringify({ expiresAt: 1 });
      const ttlIndexes = indexes.filter((index) => isExpiresAtKey(index) && index.expireAfterSeconds !== undefined);
      const hasPlainIndex = indexes.some((index) => isExpiresAtKey(index) && index.expireAfterSeconds === undefined);

      for (const index of ttlIndexes) {
        await this.avatarModel.collection.dropIndex(index.name);
        this.logger.log(`Index TTL « ${index.name} » des avatars supprimé (expiration gérée par le cron)`);
      }
      // Un index simple portant déjà la même clé suffit (idempotence).
      if (!hasPlainIndex) {
        await this.avatarModel.collection.createIndex({ expiresAt: 1 }, { name });
      }
    } catch (error: any) {
      // 26 = NamespaceNotFound : la collection n'existe pas encore → rien à migrer.
      if (error?.code === 26) return;
      this.logger.error(`Migration de l'index expiresAt des avatars échouée: ${error?.message || error}`);
    }
  }

  // ------------------------------------------------------------------
  // Cron d'expiration explicite des avatars (remplace le TTL Mongo)
  // ------------------------------------------------------------------

  /**
   * Toutes les minutes (lease) : supprime les avatars NON persistants expirés
   * (`expiresAt <= now`, 200 max par tick) avec leurs messages (émis OU reçus),
   * puis émet `avatar:removed` à la room de la table de chaque avatar.
   * Les avatars persistants ne sont jamais touchés (filtre `isPersistant != true`).
   */
  @Cron('* * * * *', { timeZone: 'Africa/Douala' })
  async purgeExpiredAvatars(): Promise<void> {
    if (!(await this.cronLease.acquire('chat.avatar-expiry', 50 * 1000))) return;
    try {
      const now = new Date();
      const expired = await this.avatarModel
        .find({ isPersistant: { $ne: true }, expiresAt: { $lte: now } })
        .select('_id tableId')
        .sort({ expiresAt: 1 })
        .limit(AVATAR_EXPIRY_BATCH_SIZE)
        .lean();
      if (!expired.length) return;

      const ids = expired.map((avatar: any) => avatar._id);
      const messages = await this.messageModel.deleteMany({
        $or: [{ fromAvatarId: { $in: ids } }, { toAvatarId: { $in: ids } }],
      });
      // Annonce temps réel AVANT la suppression, pour chaque avatar, dans la
      // room de sa table (un avatar persistant n'entre jamais dans ce lot).
      for (const avatar of expired as any[]) {
        if (avatar.tableId) this.realtime.emitAvatarRemoved(String(avatar.tableId), String(avatar._id));
      }
      // Garde-fou : un avatar devenu persistant entre-temps n'est pas supprimé.
      const avatars = await this.avatarModel.deleteMany({
        _id: { $in: ids },
        isPersistant: { $ne: true },
      });

      this.logger.log(
        `chat.avatar-expiry : ${avatars.deletedCount || 0} avatars expirés supprimés, ${messages.deletedCount || 0} messages supprimés`,
      );
    } catch (error: any) {
      this.logger.warn(`chat.avatar-expiry failed: ${error?.message || error}`);
    }
  }

  // ------------------------------------------------------------------
  // Cron de purge des orphelins (toutes les 10 minutes)
  // ------------------------------------------------------------------

  /**
   * Purge toutes les 10 minutes (Africa/Douala), protégée par lease :
   * - avatars orphelins (siège supprimé — filet de sécurité) : non persistants
   *   → supprimés avec leurs messages + `avatar:removed` ; persistants →
   *   détachés (positionId/tableId retirés) + `avatar:removed` ;
   * - messages orphelins : émetteur OU destinataire (privé) n'existe plus.
   * L'expiration des avatars est gérée par `purgeExpiredAvatars` (chaque minute).
   */
  @Cron('*/10 * * * *', { timeZone: 'Africa/Douala' })
  async purgeExpired() {
    if (!(await this.cronLease.acquire('chat.purge', 9 * 60 * 1000))) return;
    try {
      let avatarsDeleted = 0;
      let avatarsDetached = 0;
      let messagesDeleted = 0;

      // 1. Avatars orphelins : leur position (siège) n'existe plus.
      const avatarPositionIds = (await this.avatarModel.distinct('positionId')) as any[];
      const alivePositions = await this.positionModel
        .find({ _id: { $in: avatarPositionIds } })
        .select('_id')
        .lean();
      const alivePositionIds = new Set(alivePositions.map((p: any) => String(p._id)));
      const orphanPositionIds = avatarPositionIds.filter((id: any) => !alivePositionIds.has(String(id)));
      if (orphanPositionIds.length) {
        const orphans = await this.avatarModel
          .find({ positionId: { $in: orphanPositionIds } })
          .select('_id tableId isPersistant')
          .lean();
        const ephemeral = orphans.filter((a: any) => !a.isPersistant).map((a: any) => a._id);
        const persistent = orphans.filter((a: any) => a.isPersistant).map((a: any) => a._id);
        if (ephemeral.length) {
          const messages = await this.messageModel.deleteMany({
            $or: [{ fromAvatarId: { $in: ephemeral } }, { toAvatarId: { $in: ephemeral } }],
          });
          const avatars = await this.avatarModel.deleteMany({ _id: { $in: ephemeral }, isPersistant: { $ne: true } });
          messagesDeleted += messages.deletedCount || 0;
          avatarsDeleted += avatars.deletedCount || 0;
        }
        if (persistent.length) {
          // Persistant : détaché (avatar et messages conservés).
          const detached = await this.avatarModel.updateMany(
            { _id: { $in: persistent }, isPersistant: true },
            { $unset: { positionId: 1, tableId: 1 } },
          );
          avatarsDetached += detached.modifiedCount || 0;
        }
        // avatar:removed pour chaque avatar orphelin — room de sa table.
        for (const orphan of orphans as any[]) {
          if (orphan.tableId) this.realtime.emitAvatarRemoved(String(orphan.tableId), String(orphan._id));
        }
      }

      // 2. Messages orphelins : émetteur OU destinataire ne référence plus d'avatar.
      const senderIds = await this.messageModel.distinct('fromAvatarId');
      const recipientIds = await this.messageModel.distinct('toAvatarId');
      const candidates = new Map<string, any>();
      for (const id of [...senderIds, ...recipientIds]) {
        if (id) candidates.set(String(id), id);
      }
      if (candidates.size) {
        const alive = await this.avatarModel
          .find({ _id: { $in: [...candidates.values()] } })
          .select('_id')
          .lean();
        const aliveIds = new Set(alive.map((avatar: any) => String(avatar._id)));
        const orphanIds = [...candidates.values()].filter((id: any) => !aliveIds.has(String(id)));
        if (orphanIds.length) {
          const orphans = await this.messageModel.deleteMany({
            $or: [{ fromAvatarId: { $in: orphanIds } }, { toAvatarId: { $in: orphanIds } }],
          });
          messagesDeleted += orphans.deletedCount || 0;
        }
      }

      if (avatarsDeleted || avatarsDetached || messagesDeleted) {
        this.logger.log(
          `chat.purge : ${avatarsDeleted} avatars orphelins supprimés, ${avatarsDetached} détachés, ${messagesDeleted} messages nettoyés`,
        );
      }
    } catch (error: any) {
      this.logger.warn(`chat.purge failed: ${error?.message || error}`);
    }
  }

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  /**
   * Avatar réutilisable de l'utilisateur — il en existe AU PLUS UN (persistant,
   * ou non persistant non expiré). Le plus récent est retenu si des doublons
   * historiques subsistent encore (`createdAt desc`).
   */
  private async findOwnedAvatar(ownerId: Types.ObjectId, now: Date): Promise<ChatUserDocument | null> {
    return this.avatarModel.findOne({ userId: ownerId, $or: this.reusableOr(now) }).sort({ createdAt: -1 });
  }

  /**
   * Nettoie les avatars surnuméraires d'un utilisateur (doublons hérités de
   * l'ancienne règle « un avatar par utilisateur et siège »). `keepId` est
   * exclu du filtre : l'avatar conservé n'est JAMAIS touché.
   * - non persistants : messages (émis ET reçus) supprimés, avatars supprimés,
   *   `avatar:removed` émis AVANT la suppression sur la room de leur table ;
   * - persistants : détachés (`$unset` positionId + tableId ; restaurantId,
   *   identité et messages conservés) + `avatar:removed` sur leur ancienne
   *   table.
   * Scope strictement `userId = ownerId` : l'avatar d'un tiers n'est jamais
   * touché. Journal : compteurs uniquement, aucun id.
   */
  private async enforceSingleAvatar(ownerId: Types.ObjectId, keepId: Types.ObjectId): Promise<void> {
    const others: any[] = await this.avatarModel
      .find({ userId: ownerId, _id: { $ne: keepId } })
      .select('_id isPersistant tableId')
      .lean();
    if (!others.length) return;

    const ephemeral = others.filter((avatar) => !avatar.isPersistant).map((avatar) => avatar._id);
    const persistent = others.filter((avatar) => avatar.isPersistant).map((avatar) => avatar._id);

    let messagesDeleted = 0;
    if (ephemeral.length) {
      const messages = await this.messageModel.deleteMany({
        $or: [{ fromAvatarId: { $in: ephemeral } }, { toAvatarId: { $in: ephemeral } }],
      });
      messagesDeleted = messages.deletedCount || 0;
      // Annonce temps réel AVANT la suppression, room de la table de chaque avatar.
      for (const avatar of others) {
        if (!avatar.isPersistant && avatar.tableId) {
          this.realtime.emitAvatarRemoved(String(avatar.tableId), String(avatar._id));
        }
      }
      // Garde-fou : un avatar devenu persistant entre-temps n'est pas supprimé.
      await this.avatarModel.deleteMany({ _id: { $in: ephemeral }, isPersistant: { $ne: true } });
    }
    if (persistent.length) {
      for (const avatar of others) {
        if (avatar.isPersistant && avatar.tableId) {
          this.realtime.emitAvatarRemoved(String(avatar.tableId), String(avatar._id));
        }
      }
      // Persistant : détaché, jamais supprimé (avatar et messages conservés).
      await this.avatarModel.updateMany(
        { _id: { $in: persistent }, isPersistant: true },
        { $unset: { positionId: 1, tableId: 1 } },
      );
    }

    this.logger.warn(
      `chat.avatar-single : ${ephemeral.length} avatars en doublon supprimés, ${persistent.length} détachés, ${messagesDeleted} messages supprimés`,
    );
  }

  /**
   * Certification héritée du compte propriétaire (badge bleu). Silencieux :
   * sans session, ou utilisateur introuvable → non vérifié (défaut).
   */
  private async resolveIsVerified(actor: JwtPayload | undefined): Promise<boolean> {
    if (!actor?.sub) return false;
    const owner = await this.userModel.findById(actor.sub).select('isVerified').lean();
    return !!(owner as any)?.isVerified;
  }

  /**
   * Projection publique d'un avatar (m2 — userId jamais exposé) : pseudo,
   * sex, photoUrl, status, socialUrls, _id, positionId, tableId, isVerified.
   * PAS userId, PAS expiresAt, PAS restaurantId.
   */
  private projectAvatar(avatar: any) {
    return {
      _id: avatar._id,
      positionId: avatar.positionId,
      tableId: avatar.tableId,
      pseudo: avatar.pseudo,
      sex: avatar.sex,
      photoUrl: avatar.photoUrl,
      status: avatar.status,
      socialUrls: avatar.socialUrls || {},
      isVerified: !!avatar.isVerified,
    };
  }

  /**
   * Projection PROPRIÉTAIRE : réservée à l'utilisateur qui possède l'avatar
   * (by-qr, création réutilisée, claim). Ajoute ce qui ne doit pas partir vers
   * les autres clients : `isPersistant`, `expiresAt` (null si persistant),
   * `restaurantId`. Jamais `userId`.
   */
  private ownAvatarProjection(avatar: any) {
    return {
      _id: avatar._id,
      pseudo: avatar.pseudo,
      sex: avatar.sex,
      photoUrl: avatar.photoUrl,
      status: avatar.status,
      isPersistant: !!avatar.isPersistant,
      expiresAt: avatar.isPersistant ? null : (avatar.expiresAt ?? null),
      restaurantId: avatar.restaurantId ?? null,
      tableId: avatar.tableId ?? null,
      positionId: avatar.positionId ?? null,
      isVerified: !!avatar.isVerified,
    };
  }

  /** Condition « avatar réutilisable » : persistant, ou non persistant non expiré. */
  private reusableOr(now: Date): any[] {
    return [{ isPersistant: true }, { expiresAt: { $gt: now } }];
  }

  /** Identifiant propriétaire (ObjectId) de l'actor, ou null si absent/invalide. */
  private toOwnerId(actor: JwtPayload | undefined): Types.ObjectId | null {
    if (!actor?.sub || !Types.ObjectId.isValid(actor.sub)) return null;
    return new Types.ObjectId(actor.sub);
  }
}
