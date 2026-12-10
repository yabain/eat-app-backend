import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { NotificationDelivery, NotificationDeliverySchema } from '../../database/schemas/notification-delivery.schema';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { NotificationDeliveryLogService } from './notification-delivery-log.service';
import { NotificationRetryService } from './notification-retry.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

@Module({
  imports: [
    WhatsappModule,
    MongooseModule.forFeature([
      { name: NotificationDelivery.name, schema: NotificationDeliverySchema },
    ]),
  ],
  controllers: [NotificationsController],
  providers: [NotificationsService, NotificationDeliveryLogService, NotificationRetryService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
