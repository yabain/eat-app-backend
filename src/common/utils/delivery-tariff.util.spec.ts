import {
  DEFAULT_NIGHT_TARIFF_WINDOW,
  effectiveDeliveryFee,
  isNightDeliveryTime,
  normalizeTimeOfDay,
  parseTimeToMinutes,
} from './delivery-tariff.util';

const WINDOW = { startMinutes: 20 * 60 + 30, endMinutes: 8 * 60, timezone: 'Africa/Douala' };

/** Africa/Douala = UTC+1 toute l'année (pas d'heure d'été). */
function douala(dateTimeWithOffset: string): Date {
  return new Date(`${dateTimeWithOffset}+01:00`);
}

describe('delivery-tariff.util', () => {
  describe('normalizeTimeOfDay', () => {
    it('normalise H:mm et HH:mm en HH:mm', () => {
      expect(normalizeTimeOfDay('8:05')).toBe('08:05');
      expect(normalizeTimeOfDay(' 20:30 ')).toBe('20:30');
      expect(normalizeTimeOfDay('00:00')).toBe('00:00');
      expect(normalizeTimeOfDay('23:59')).toBe('23:59');
    });

    it('rejette les valeurs invalides', () => {
      expect(normalizeTimeOfDay('24:00')).toBeNull();
      expect(normalizeTimeOfDay('20:60')).toBeNull();
      expect(normalizeTimeOfDay('20h30')).toBeNull();
      expect(normalizeTimeOfDay('')).toBeNull();
      expect(normalizeTimeOfDay(null)).toBeNull();
      expect(normalizeTimeOfDay(1230)).toBeNull();
    });
  });

  describe('parseTimeToMinutes', () => {
    it('convertit une heure valide', () => {
      expect(parseTimeToMinutes('20:30', 0)).toBe(1230);
      expect(parseTimeToMinutes('08:00', 0)).toBe(480);
      expect(parseTimeToMinutes('00:00', 999)).toBe(0);
    });

    it('retourne le fallback si la valeur est absente ou invalide', () => {
      expect(parseTimeToMinutes(undefined, 1230)).toBe(1230);
      expect(parseTimeToMinutes('bad', 480)).toBe(480);
    });
  });

  describe('isNightDeliveryTime', () => {
    it('reconnaît la plage de nuit à cheval sur minuit', () => {
      expect(isNightDeliveryTime(douala('2026-01-01T20:30:00'), WINDOW)).toBe(true);
      expect(isNightDeliveryTime(douala('2026-01-01T23:00:00'), WINDOW)).toBe(true);
      expect(isNightDeliveryTime(douala('2026-01-01T00:30:00'), WINDOW)).toBe(true);
      expect(isNightDeliveryTime(douala('2026-01-01T07:59:00'), WINDOW)).toBe(true);
    });

    it('reconnaît les bornes exclues et le jour', () => {
      expect(isNightDeliveryTime(douala('2026-01-01T20:29:00'), WINDOW)).toBe(false);
      expect(isNightDeliveryTime(douala('2026-01-01T08:00:00'), WINDOW)).toBe(false);
      expect(isNightDeliveryTime(douala('2026-01-01T12:00:00'), WINDOW)).toBe(false);
    });

    it('désactive le tarif de nuit quand la plage est vide', () => {
      expect(
        isNightDeliveryTime(douala('2026-01-01T23:00:00'), {
          startMinutes: 0,
          endMinutes: 0,
          timezone: 'Africa/Douala',
        }),
      ).toBe(false);
    });

    it('utilise la fenêtre par défaut si aucune n\'est fournie', () => {
      expect(isNightDeliveryTime(douala('2026-01-01T23:00:00'))).toBe(true);
      expect(DEFAULT_NIGHT_TARIFF_WINDOW.startMinutes).toBe(1230);
    });
  });

  describe('effectiveDeliveryFee', () => {
    const zone = { deliveryFee: 1000, nightDeliveryFee: 1500 };

    it('applique le tarif de nuit pendant la plage', () => {
      expect(effectiveDeliveryFee(zone, WINDOW, douala('2026-01-01T23:00:00'))).toBe(1500);
    });

    it('applique le tarif du jour en dehors de la plage', () => {
      expect(effectiveDeliveryFee(zone, WINDOW, douala('2026-01-01T12:00:00'))).toBe(1000);
    });

    it('applique le tarif du jour si la zone n\'a pas de tarif de nuit', () => {
      expect(
        effectiveDeliveryFee(
          { deliveryFee: 1000 },
          WINDOW,
          douala('2026-01-01T23:00:00'),
        ),
      ).toBe(1000);
    });
  });
});
