/**
 * Tarification de livraison selon l'heure (fuseau de la plateforme).
 *
 * - Tarif du jour : `deliveryFee` de la zone (appliqué en dehors de la plage de nuit).
 * - Tarif de nuit : `nightDeliveryFee` de la zone, appliqué pendant la plage
 *   configurée dans les paramètres plateforme (`delivery.nightStartTime` /
 *   `delivery.nightEndTime`, format HH:mm, fuseau `ordering.timezone`).
 *   Si la zone n'a pas de tarif de nuit renseigné, le tarif du jour reste appliqué.
 */
export const DEFAULT_NIGHT_TARIFF_START_TIME = '20:30';
export const DEFAULT_NIGHT_TARIFF_END_TIME = '08:00';
export const DEFAULT_NIGHT_TARIFF_START_MINUTES = 20 * 60 + 30; // 20h30
export const DEFAULT_NIGHT_TARIFF_END_MINUTES = 8 * 60; // 08h00
export const DELIVERY_TARIFF_TIMEZONE = 'Africa/Douala';

export interface NightTariffWindow {
  /** Minutes depuis minuit (0-1439) du début de la plage de nuit (inclus). */
  startMinutes: number;
  /** Minutes depuis minuit (0-1439) de fin de la plage de nuit (exclue). */
  endMinutes: number;
  /** Fuseau IANA utilisé pour évaluer l'heure courante. */
  timezone: string;
}

/** Fenêtre par défaut, utilisée si les paramètres ne sont pas disponibles. */
export const DEFAULT_NIGHT_TARIFF_WINDOW: NightTariffWindow = {
  startMinutes: DEFAULT_NIGHT_TARIFF_START_MINUTES,
  endMinutes: DEFAULT_NIGHT_TARIFF_END_MINUTES,
  timezone: DELIVERY_TARIFF_TIMEZONE,
};

const TIME_OF_DAY_PATTERN = /^([0-9]{1,2}):([0-9]{2})$/;

/**
 * Normalise une heure « HH:mm » (ou « H:mm ») en « HH:mm ».
 * Retourne `null` si la valeur n'est pas une heure valide.
 */
export function normalizeTimeOfDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = TIME_OF_DAY_PATTERN.exec(value.trim());
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || hours < 0 || hours > 23) return null;
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) return null;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** Convertit « HH:mm » en minutes depuis minuit, ou renvoie `fallback`. */
export function parseTimeToMinutes(value: unknown, fallback: number): number {
  const normalized = normalizeTimeOfDay(value);
  if (!normalized) return fallback;
  const [hours, minutes] = normalized.split(':').map(Number);
  return hours * 60 + minutes;
}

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

/**
 * Vrai si l'instant tombe dans la plage de nuit (inclus au début, exclu à la fin).
 * La plage peut chevaucher minuit (ex. 20:30 → 08:00). Une plage vide
 * (`startMinutes === endMinutes`) désactive le tarif de nuit.
 */
export function isNightDeliveryTime(
  now: Date = new Date(),
  window: NightTariffWindow = DEFAULT_NIGHT_TARIFF_WINDOW,
): boolean {
  if (window.startMinutes === window.endMinutes) return false;
  const minutes = minutesOfDayInTz(now, window.timezone);
  return minutes >= window.startMinutes || minutes < window.endMinutes;
}

/** Frais de livraison applicables à une zone à un instant donné. */
export function effectiveDeliveryFee(
  zone: { deliveryFee: number; nightDeliveryFee?: number | null },
  window: NightTariffWindow = DEFAULT_NIGHT_TARIFF_WINDOW,
  now: Date = new Date(),
): number {
  if (zone.nightDeliveryFee != null && isNightDeliveryTime(now, window)) return Number(zone.nightDeliveryFee);
  return Number(zone.deliveryFee);
}
