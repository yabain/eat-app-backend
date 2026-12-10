import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ClientSession, Model } from 'mongoose';
import { RestaurantDocument } from '../../database/schemas/restaurant.schema';

export const RESTAURANT_NOT_ORDERABLE_MESSAGE =
  "Ce restaurant n'accepte pas de commandes pour le moment.";

/**
 * Refuse toute prise de commande (aperçu, création, ajout au panier) pour un
 * restaurant désactivé. Même critère que les lectures publiques (status 'active').
 */
export async function assertRestaurantOrderable(
  restaurantModel: Model<RestaurantDocument>,
  restaurantId: string,
  session?: ClientSession,
): Promise<void> {
  const restaurant = await restaurantModel
    .findById(restaurantId)
    .select('status')
    .session(session || null);
  if (!restaurant) throw new NotFoundException('Restaurant not found');
  if (restaurant.status !== 'active') {
    throw new BadRequestException(RESTAURANT_NOT_ORDERABLE_MESSAGE);
  }
}
