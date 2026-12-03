import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../../database/schemas/user.schema';
import { Delivery, DeliverySchema } from '../../database/schemas/delivery.schema';
import { ChatUser, ChatUserSchema } from '../../database/schemas/chat-user.schema';
import { ChatModule } from '../chat/chat.module';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { UsersPublicController } from './users.public.controller';

@Module({
  imports: [
    // Fournit ChatRealtimeService pour propager la certification aux avatars yChat
    // en temps réel (avatar:updated). Pas de cycle : ChatModule n'importe pas UsersModule.
    ChatModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Delivery.name, schema: DeliverySchema },
      // Synchronisation du badge de certification des avatars yChat liés (userId).
      { name: ChatUser.name, schema: ChatUserSchema },
    ]),
  ],
  providers: [UsersService],
  controllers: [UsersController, UsersPublicController],
  exports: [UsersService],
})
export class UsersModule {}
