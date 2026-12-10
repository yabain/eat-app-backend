import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { NotificationDeliveryStatus } from '../../../database/schemas/notification-delivery.schema';
import { NotificationDeliveryQueryDto } from './notification-delivery-query.dto';

describe('NotificationDeliveryQueryDto — filtre de statut', () => {
  const check = (status: string) =>
    validate(plainToInstance(NotificationDeliveryQueryDto, { status }));

  it('accepts every journal status, including unconfirmed', async () => {
    for (const status of Object.values(NotificationDeliveryStatus)) {
      expect(await check(status)).toHaveLength(0);
    }
    expect(await check('unconfirmed')).toHaveLength(0);
  });

  it('rejects an unknown status', async () => {
    expect((await check('lost')).length).toBeGreaterThan(0);
  });
});
