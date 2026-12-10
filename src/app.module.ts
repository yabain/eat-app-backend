import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { RestaurantsModule } from './modules/restaurants/restaurants.module';
import { CategoriesModule } from './modules/categories/categories.module';
import { MenuModule } from './modules/menu/menu.module';
import { DeliveryZonesModule } from './modules/delivery-zones/delivery-zones.module';
import { PromoCodesModule } from './modules/promo-codes/promo-codes.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { DeliveriesModule } from './modules/deliveries/deliveries.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { CartsModule } from './modules/carts/carts.module';
import { FeedbacksModule } from './modules/feedbacks/feedbacks.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { BalancesModule } from './modules/balances/balances.module';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { PlatformSettingsModule } from './modules/platform-settings/platform-settings.module';
import { AnnouncementsModule } from './modules/announcements/announcements.module';
import { WhatsappModule } from './modules/whatsapp/whatsapp.module';
import { ProspectsModule } from './modules/prospects/prospects.module';
import { TrackingModule } from './modules/tracking/tracking.module';
import { FavoritesModule } from './modules/favorites/favorites.module';
import { MerlinModule } from './modules/merlin/merlin.module';
import { ChatModule } from './modules/chat/chat.module';
import { TablesModule } from './modules/tables/tables.module';
import { ShareModule } from './modules/share/share.module';
import { CronLeaseModule } from './common/cron-lease/cron-lease.module';
import { CryptoModule } from './common/crypto/crypto.module';
import { validate } from './config/env.validation';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate }),
    ScheduleModule.forRoot(),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.get<string>('MONGODB_URI'),
      }),
    }),
    AuthModule,
    UsersModule,
    RestaurantsModule,
    CategoriesModule,
    MenuModule,
    DeliveryZonesModule,
    PromoCodesModule,
    OrdersModule,
    PaymentsModule,
    DeliveriesModule,
    NotificationsModule,
    UploadsModule,
    CartsModule,
    FeedbacksModule,
    DashboardModule,
    BalancesModule,
    AuditLogsModule,
    PlatformSettingsModule,
    AnnouncementsModule,
    WhatsappModule,
    ProspectsModule,
    TrackingModule,
    FavoritesModule,
    MerlinModule,
    ChatModule,
    TablesModule,
    ShareModule,
    CronLeaseModule,
    CryptoModule,
  ],
})
export class AppModule {}
