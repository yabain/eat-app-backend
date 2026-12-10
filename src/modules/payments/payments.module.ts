import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Payment, PaymentSchema } from '../../database/schemas/payment.schema';
import { Order, OrderSchema } from '../../database/schemas/order.schema';
import { User, UserSchema } from '../../database/schemas/user.schema';
import { Restaurant, RestaurantSchema } from '../../database/schemas/restaurant.schema';
import { Balance, BalanceSchema } from '../../database/schemas/balance.schema';
import { BalanceTransaction, BalanceTransactionSchema } from '../../database/schemas/balance-transaction.schema';
import { WithdrawalRequest, WithdrawalRequestSchema } from '../../database/schemas/withdrawal-request.schema';
import { DigikuntzWebhookController, PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { DigikuntzProvider } from './providers/digikuntz.provider';
import { NotificationsModule } from '../notifications/notifications.module';
import { MenuModule } from '../menu/menu.module';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Payment.name, schema: PaymentSchema },
      { name: Order.name, schema: OrderSchema },
      { name: User.name, schema: UserSchema },
      { name: Restaurant.name, schema: RestaurantSchema },
      { name: Balance.name, schema: BalanceSchema },
      { name: BalanceTransaction.name, schema: BalanceTransactionSchema },
      { name: WithdrawalRequest.name, schema: WithdrawalRequestSchema },
    ]),
    NotificationsModule,
    MenuModule,
    PlatformSettingsModule,
  ],
  providers: [PaymentsService, DigikuntzProvider],
  controllers: [PaymentsController, DigikuntzWebhookController],
  exports: [PaymentsService],
})
export class PaymentsModule {}
