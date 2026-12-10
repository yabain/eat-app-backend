import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { ValidationError, validate } from 'class-validator';
import { PlatformSettingsService, resolvePaymentLimits, resolvePaymentMethods } from './platform-settings.service';
import { UpdatePlatformSettingsDto } from './dto/platform-settings.dto';

function settingsDoc(data: any) {
  return { toObject: () => data };
}

describe('PlatformSettingsService — plage tarifaire de nuit', () => {
  let model: any;
  let service: PlatformSettingsService;

  beforeEach(() => {
    model = {
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
      create: jest.fn(),
    };
    service = new PlatformSettingsService(model, {} as any);
  });

  it('lit la plage configurée et le fuseau des heures de service', async () => {
    model.findOne.mockResolvedValue(
      settingsDoc({
        ordering: { timezone: 'Africa/Douala' },
        delivery: { nightStartTime: '21:15', nightEndTime: '06:45' },
      }),
    );

    await expect(service.getNightTariffWindow()).resolves.toEqual({
      startMinutes: 1275,
      endMinutes: 405,
      timezone: 'Africa/Douala',
    });
  });

  it('retombe sur les valeurs par défaut si delivery est absent', async () => {
    model.findOne.mockResolvedValue(settingsDoc({ ordering: { timezone: 'Europe/Paris' } }));

    await expect(service.getNightTariffWindow()).resolves.toEqual({
      startMinutes: 20 * 60 + 30,
      endMinutes: 8 * 60,
      timezone: 'Europe/Paris',
    });
  });

  it('rejette une plage vide (début = fin)', async () => {
    model.findOne.mockResolvedValue(
      settingsDoc({ delivery: { nightStartTime: '20:30', nightEndTime: '08:00' } }),
    );

    await expect(
      service.updateSettings({ delivery: { nightStartTime: '10:00', nightEndTime: '10:00' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('normalise et écrit toujours les deux bornes', async () => {
    model.findOne.mockResolvedValue(
      settingsDoc({ delivery: { nightStartTime: '20:30', nightEndTime: '08:00' } }),
    );
    model.findOneAndUpdate.mockResolvedValue(
      settingsDoc({ delivery: { nightStartTime: '21:05', nightEndTime: '06:45' } }),
    );

    await service.updateSettings({
      delivery: { nightStartTime: '21:05', nightEndTime: '6:45' },
    });

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { key: 'public' },
      {
        $set: {
          'delivery.nightStartTime': '21:05',
          'delivery.nightEndTime': '06:45',
        },
      },
      { new: true, runValidators: true },
    );
  });
});

describe('resolvePaymentMethods', () => {
  it('renvoie toujours les deux méthodes, actives par défaut, si rien n’est stocké', () => {
    expect(resolvePaymentMethods(undefined)).toEqual([
      { method: 'ORANGEMONEY', activeEncaissement: true, activeDecaissement: true, order: 0 },
      { method: 'MTN', activeEncaissement: true, activeDecaissement: true, order: 1 },
    ]);
  });

  it('conserve une désactivation explicite, encaissement et décaissement séparés', () => {
    const resolved = resolvePaymentMethods([
      { method: 'MTN', activeEncaissement: false, activeDecaissement: true, order: 0 },
    ]);
    expect(resolved.find((m) => m.method === 'MTN')).toEqual(
      expect.objectContaining({ activeEncaissement: false, activeDecaissement: true }),
    );
    expect(resolved.find((m) => m.method === 'ORANGEMONEY')?.activeEncaissement).toBe(true);
  });
});

describe('PlatformSettingsService — méthodes de paiement', () => {
  it('désactiver toutes les méthodes donne une liste vide (aucune méthode, pas « tout autorisé »)', async () => {
    const model = {
      findOne: jest.fn().mockResolvedValue(
        settingsDoc({
          payment: {
            methods: [
              { method: 'ORANGEMONEY', activeEncaissement: false, activeDecaissement: false, order: 0 },
              { method: 'MTN', activeEncaissement: false, activeDecaissement: false, order: 1 },
            ],
          },
        }),
      ),
    } as any;
    const service = new PlatformSettingsService(model, {} as any);

    await expect(service.getActiveEncaissementMethods()).resolves.toEqual([]);
    await expect(service.getActiveDecaissementMethods()).resolves.toEqual([]);
  });

  it('encaissement et décaissement sont indépendants', async () => {
    const model = {
      findOne: jest.fn().mockResolvedValue(
        settingsDoc({
          payment: {
            methods: [
              { method: 'ORANGEMONEY', activeEncaissement: true, activeDecaissement: false, order: 0 },
              { method: 'MTN', activeEncaissement: false, activeDecaissement: true, order: 1 },
            ],
          },
        }),
      ),
    } as any;
    const service = new PlatformSettingsService(model, {} as any);

    await expect(service.getActiveEncaissementMethods()).resolves.toEqual(['ORANGEMONEY']);
    await expect(service.getActiveDecaissementMethods()).resolves.toEqual(['MTN']);
  });
});

describe('resolvePaymentLimits', () => {
  const DEFAULTS = {
    encaissementMin: 100,
    encaissementMax: 500000,
    decaissementMin: 100,
    decaissementMax: 150000,
  };

  it('renvoie les valeurs par défaut quand rien n’est stocké', () => {
    expect(resolvePaymentLimits(undefined)).toEqual(DEFAULTS);
    expect(resolvePaymentLimits(null)).toEqual(DEFAULTS);
    expect(resolvePaymentLimits({})).toEqual(DEFAULTS);
  });

  it('complète uniquement les champs absents ou invalides', () => {
    expect(resolvePaymentLimits({ encaissementMin: 250, decaissementMax: 'abc', encaissementMax: 1.5 })).toEqual({
      ...DEFAULTS,
      encaissementMin: 250,
    });
  });

  it('conserve les valeurs stockées valides', () => {
    expect(
      resolvePaymentLimits({
        encaissementMin: 1,
        encaissementMax: 10000000,
        decaissementMin: 2000,
        decaissementMax: 75000,
      }),
    ).toEqual({
      encaissementMin: 1,
      encaissementMax: 10000000,
      decaissementMin: 2000,
      decaissementMax: 75000,
    });
  });
});

describe('PlatformSettingsService — bornes de montant (payment.limits)', () => {
  const STORED_LIMITS = {
    encaissementMin: 100,
    encaissementMax: 500000,
    decaissementMin: 100,
    decaissementMax: 150000,
  };

  let model: any;
  let service: PlatformSettingsService;

  beforeEach(() => {
    model = {
      findOne: jest.fn().mockResolvedValue(settingsDoc({ payment: { limits: STORED_LIMITS } })),
      findOneAndUpdate: jest.fn().mockImplementation(async (_filter: any, update: any) =>
        settingsDoc({ payment: { limits: update.$set['payment.limits'] } }),
      ),
      create: jest.fn(),
    };
    service = new PlatformSettingsService(model, {} as any);
  });

  it('rejette un min > max pour les encaissements (aucune écriture)', async () => {
    await expect(
      service.updateSettings({ payment: { limits: { encaissementMin: 600000, encaissementMax: 500000 } } } as any),
    ).rejects.toThrow('encaissementMin doit être inférieur ou égal à encaissementMax');

    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejette un min > max pour les décaissements (aucune écriture)', async () => {
    await expect(
      service.updateSettings({ payment: { limits: { decaissementMin: 200000 } } } as any),
    ).rejects.toThrow('decaissementMin doit être inférieur ou égal à decaissementMax');

    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejette un montant non entier', async () => {
    await expect(
      service.updateSettings({ payment: { limits: { decaissementMax: 1500.5 } } } as any),
    ).rejects.toThrow('decaissementMax doit être un nombre entier');
    await expect(
      service.updateSettings({ payment: { limits: { encaissementMin: null } } } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejette une valeur hors intervalle [1, 10000000]', async () => {
    await expect(
      service.updateSettings({ payment: { limits: { encaissementMin: 0 } } } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateSettings({ payment: { limits: { encaissementMax: 10000001 } } } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('un PATCH partiel conserve les autres valeurs stockées et écrit l’objet complet', async () => {
    await service.updateSettings({ payment: { limits: { decaissementMax: 200000 } } } as any);

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { key: 'public' },
      {
        $set: {
          'payment.limits': {
            encaissementMin: 100,
            encaissementMax: 500000,
            decaissementMin: 100,
            decaissementMax: 200000,
          },
        },
      },
      { new: true, runValidators: true },
    );
  });

  it('la validation min <= max porte sur la fusion avec la valeur stockée', async () => {
    // Stocké : encaissementMax = 500000. Un PATCH qui ne touche que le min à 600000 est refusé.
    await expect(
      service.updateSettings({ payment: { limits: { encaissementMin: 600000 } } } as any),
    ).rejects.toThrow('encaissementMin doit être inférieur ou égal à encaissementMax');

    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('un PATCH sans limits ne touche pas aux bornes (méthodes seules)', async () => {
    await service.updateSettings({
      payment: { methods: [{ method: 'MTN', activeEncaissement: true, activeDecaissement: true }] },
    } as any);

    const update = model.findOneAndUpdate.mock.calls[0][1];
    expect(Object.keys(update.$set)).not.toContain('payment.limits');
    expect(Object.keys(update.$set)).toContain('payment.methods');
  });

  it('getPaymentLimits renvoie les valeurs par défaut sur un document sans limits', async () => {
    model.findOne.mockResolvedValue(settingsDoc({ payment: { methods: [] } }));

    await expect(service.getPaymentLimits()).resolves.toEqual({
      encaissementMin: 100,
      encaissementMax: 500000,
      decaissementMin: 100,
      decaissementMax: 150000,
    });
  });

  it('getPublicSettings et la vue admin exposent payment.limits complet (défauts inclus)', async () => {
    model.findOne.mockResolvedValue(settingsDoc({ payment: { methods: [] } }));

    const publicView: any = await service.getPublicSettings();
    const adminView: any = await service.getAdminSettings();

    const expected = {
      encaissementMin: 100,
      encaissementMax: 500000,
      decaissementMin: 100,
      decaissementMax: 150000,
    };
    expect(publicView.payment.limits).toEqual(expected);
    expect(adminView.payment.limits).toEqual(expected);
    expect(publicView.payment.methods).toHaveLength(2);
  });
});

describe('DTO — validation des bornes de montant', () => {
  function messagesFor(errors: ValidationError[]): string[] {
    return errors.flatMap((e): string[] => [
      ...(Object.values(e.constraints ?? {}) as string[]),
      ...messagesFor(e.children ?? []),
    ]);
  }

  async function errorsFor(limits: Record<string, unknown>): Promise<string[]> {
    const dto = plainToInstance(UpdatePlatformSettingsDto, { payment: { limits } });
    return messagesFor(await validate(dto, { whitelist: true }));
  }

  it('accepte des entiers dans les bornes et des champs partiels', async () => {
    expect(await errorsFor({ decaissementMax: 150000 })).toEqual([]);
  });

  it('rejette un non-entier, un null, une valeur hors intervalle avec un message français', async () => {
    expect(await errorsFor({ encaissementMin: 100.5 })).toEqual(
      expect.arrayContaining(['encaissementMin doit être un nombre entier']),
    );
    expect(await errorsFor({ encaissementMin: null })).not.toHaveLength(0);
    expect(await errorsFor({ decaissementMax: 10000001 })).toEqual(
      expect.arrayContaining(['decaissementMax doit être inférieur ou égal à 10000000']),
    );
    expect(await errorsFor({ decaissementMin: 0 })).toEqual(
      expect.arrayContaining(['decaissementMin doit être supérieur ou égal à 1']),
    );
  });
});
