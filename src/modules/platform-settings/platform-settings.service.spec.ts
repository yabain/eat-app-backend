import { BadRequestException } from '@nestjs/common';
import { PlatformSettingsService } from './platform-settings.service';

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
