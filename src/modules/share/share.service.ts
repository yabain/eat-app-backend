import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { MenuItem, MenuItemDocument } from '../../database/schemas/menu-item.schema';
import { Restaurant, RestaurantDocument } from '../../database/schemas/restaurant.schema';
import {
  SHARE_SITE_NAME,
  isObjectIdString,
  normalizeText,
  pickImageUrl,
  renderSharePage,
} from './share-page.helper';

/** Projection minimale : aucun champ de commande, de stock, de prix ou de contact. */
interface MenuItemSharePreview {
  _id: Types.ObjectId;
  name: string;
  description?: string;
  image?: string;
  restaurantId?: Types.ObjectId;
}

interface RestaurantSharePreview {
  _id: Types.ObjectId;
  name: string;
  description?: string;
  coverImage?: string;
  bannerImage?: string;
  logo?: string;
}

@Injectable()
export class ShareService {
  constructor(
    @InjectModel(MenuItem.name) private readonly menuItemModel: Model<MenuItemDocument>,
    @InjectModel(Restaurant.name) private readonly restaurantModel: Model<RestaurantDocument>,
    private readonly configService: ConfigService,
  ) {}

  /** Page d'aperçu d'un produit actif appartenant à un restaurant actif. */
  async renderMenuItemPage(id: string): Promise<string> {
    if (!isObjectIdString(id)) throw new NotFoundException('Menu item not found');

    const item = await this.menuItemModel
      .findOne({ _id: id, isActive: true })
      .select({ name: 1, description: 1, image: 1, restaurantId: 1 })
      .lean<MenuItemSharePreview | null>();
    if (!item) throw new NotFoundException('Menu item not found');

    const activeRestaurant = item.restaurantId
      ? await this.restaurantModel.exists({ _id: item.restaurantId, status: 'active' })
      : null;
    if (!activeRestaurant) throw new NotFoundException('Menu item not found');

    const frontendUrl = this.requireFrontendUrl();
    return renderSharePage({
      title: normalizeText(item.name) || SHARE_SITE_NAME,
      description: item.description,
      imageUrl: pickImageUrl([item.image], this.backendUrl(), this.defaultImageUrl(frontendUrl)),
      pageUrl: `${frontendUrl}/menu-item/${encodeURIComponent(String(item._id))}`,
    });
  }

  /** Page d'aperçu d'un restaurant actif. */
  async renderRestaurantPage(id: string): Promise<string> {
    if (!isObjectIdString(id)) throw new NotFoundException('Restaurant not found');

    const restaurant = await this.restaurantModel
      .findOne({ _id: id, status: 'active' })
      .select({ name: 1, description: 1, coverImage: 1, bannerImage: 1, logo: 1 })
      .lean<RestaurantSharePreview | null>();
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    const frontendUrl = this.requireFrontendUrl();
    return renderSharePage({
      title: normalizeText(restaurant.name) || SHARE_SITE_NAME,
      description: restaurant.description,
      imageUrl: pickImageUrl(
        [restaurant.coverImage, restaurant.bannerImage, restaurant.logo],
        this.backendUrl(),
        this.defaultImageUrl(frontendUrl),
      ),
      pageUrl: `${frontendUrl}/restaurant/${encodeURIComponent(String(restaurant._id))}`,
    });
  }

  /** Même lecture de APP_URL que UploadStorageService.publicPath (slashes finaux retirés). */
  private backendUrl(): string {
    return (this.configService.get<string>('APP_URL') || '').trim().replace(/\/+$/, '');
  }

  /** URL SPA publique, sans slash final ; FRONTEND_URL sans schéma est traitée comme https (cf. NotificationsService). */
  private requireFrontendUrl(): string {
    const value = (this.configService.get<string>('FRONTEND_URL') || '').trim().replace(/\/+$/, '');
    if (!value) throw new ServiceUnavailableException('Share preview unavailable');
    return /^https?:\/\//i.test(value) ? value : `https://${value}`;
  }

  private defaultImageUrl(frontendUrl: string): string {
    return `${frontendUrl}/assets/images/eat_flyer.webp`;
  }
}
