/**
 * Tarification de livraison selon l'heure (fuseau de la plateforme).
 *
 * - Tarif du jour : `deliveryFee` de la zone (appliqué en dehors de la plage de nuit).
 * - Tarif de nuit : `nightDeliveryFee` de la zone, appliqué de 20h30 à 8h00 (8h00 exclu).
 *   Si la zone n'a pas de tarif de nuit renseigné, le tarif du jour reste appliqué.
 */
export const NIGHT_TARIFF_START_MINUTES = 20 * 60 + 30; // 20h30
export const NIGHT_TARIFF_END_MINUTES = 8 * 60; // 08h00
export const DELIVERY_TARIFF_TIMEZONE = 'Africa/Douala';

/** Minutes écoulées depuis minuit dans le fuseau donné (0 à 1439). */
export function minutesOfDayInTz(now: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 0;
  return hour * 60 + minute;
}

/** Vrai entre 20h30 (inclus) et 8h00 (exclu), à cheval sur minuit. */
export function isNightDeliveryTime(now: Date = new Date(), timezone = DELIVERY_TARIFF_TIMEZONE): boolean {
  const minutes = minutesOfDayInTz(now, timezone);
  return minutes >= NIGHT_TARIFF_START_MINUTES || minutes < NIGHT_TARIFF_END_MINUTES;
}

/** Frais de livraison applicables à une zone à un instant donné. */
export function effectiveDeliveryFee(
  zone: { deliveryFee: number; nightDeliveryFee?: number | null },
  now: Date = new Date(),
): number {
  if (zone.nightDeliveryFee != null && isNightDeliveryTime(now)) return Number(zone.nightDeliveryFee);
  return Number(zone.deliveryFee);
}
