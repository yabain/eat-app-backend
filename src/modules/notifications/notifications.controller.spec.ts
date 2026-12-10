import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NotificationsController } from './notifications.controller';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserRole } from '../../common/enums/roles.enum';

describe('NotificationsController', () => {
  it('is restricted to admins through JwtAuthGuard and RolesGuard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, NotificationsController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata('roles', NotificationsController)).toEqual([UserRole.ADMIN]);
  });

  it('delegates the list to the log service with the default pagination', async () => {
    const deliveryLog = { list: jest.fn().mockResolvedValue({ items: [], total: 0 }), findDetail: jest.fn() };
    const controller = new NotificationsController(deliveryLog as any);

    await controller.listDeliveries({ status: 'exhausted' as any, page: undefined, limit: undefined } as any);

    expect(deliveryLog.list).toHaveBeenCalledWith({ status: 'exhausted', channel: undefined, label: undefined }, 1, 20);
  });
});
