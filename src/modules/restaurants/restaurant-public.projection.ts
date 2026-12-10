/**
 * Liste blanche des champs d'un restaurant exposés sans authentification
 * (GET /restaurants/public, /restaurants/slug/:slug, /restaurants/:id et le
 * populate `restaurantId` des plats publics).
 *
 * Tout champ absent d'ici est masqué : `autoWithdrawal` (numéro et réseau de
 * retrait), `managerId` (populate du manager : email et téléphone personnels)
 * ne doivent jamais sortir sur une route publique.
 *
 * Champs retenus : ceux lus par eat-app sur les pages publiques
 * (core/models/restaurant.model.ts, restaurant-detail, home, ychat).
 */
export const RESTAURANT_PUBLIC_FIELDS = [
  '_id',
  'name',
  'slug',
  'description',
  'slogang',
  'localisation',
  'ouverture',
  'logo',
  'bannerImage',
  'coverImage',
  'phone',
  'phone1',
  'phone2',
  'email',
  'status',
  'top',
  'order',
  'createdAt',
  'updatedAt',
] as const;

/** Forme texte, pour `Query.select()` et `populate(path, select)`. */
export const RESTAURANT_PUBLIC_SELECT = RESTAURANT_PUBLIC_FIELDS.join(' ');

/** Forme projection d'agrégation (inclusion), pour `$project`. */
export function restaurantPublicAggregateProjection(extra: Record<string, 1> = {}) {
  const projection: Record<string, 1> = {};
  for (const field of RESTAURANT_PUBLIC_FIELDS) projection[field] = 1;
  return { ...projection, ...extra };
}
