import { HttpStatus } from '@nestjs/common';
import { BalancesWebhookController } from './balances.controller';
import { BalancesService } from './balances.service';

describe('BalancesWebhookController — webhook DigiKuntz', () => {
  let service: { processDigikuntzWithdrawalWebhook: jest.Mock };
  let controller: BalancesWebhookController;
  let res: { status: jest.Mock };

  beforeEach(() => {
    service = { processDigikuntzWithdrawalWebhook: jest.fn() };
    controller = new BalancesWebhookController(service as unknown as BalancesService);
    res = { status: jest.fn() };
  });

  it('répond 202 quand le provider n’a pas confirmé (aucun changement d’état)', async () => {
    service.processDigikuntzWithdrawalWebhook.mockResolvedValue({
      accepted: true,
      applied: false,
      reason: 'provider_unverified',
    });

    const result = await controller.processDigikuntzWithdrawalWebhook(
      'wid',
      { status: 'payout_error' },
      res as any,
      'tok',
    );

    expect(res.status).toHaveBeenCalledWith(HttpStatus.ACCEPTED);
    expect(result).toEqual({ accepted: true, applied: false, reason: 'provider_unverified' });
    expect(service.processDigikuntzWithdrawalWebhook).toHaveBeenCalledWith(
      'wid',
      { status: 'payout_error' },
      'tok',
    );
  });

  it('garde le statut par défaut quand la transition est appliquée', async () => {
    service.processDigikuntzWithdrawalWebhook.mockResolvedValue({ withdrawal: { status: 'paid' } });

    const result = await controller.processDigikuntzWithdrawalWebhook('wid', {}, res as any, 'tok');

    expect(res.status).not.toHaveBeenCalled();
    expect(result).toEqual({ withdrawal: { status: 'paid' } });
  });
});
