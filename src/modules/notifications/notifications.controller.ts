import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../common/enums/roles.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { NotificationDeliveryQueryDto } from './dto/notification-delivery-query.dto';
import { NotificationDeliveryLogService } from './notification-delivery-log.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@ApiTags('notifications')
@ApiBearerAuth('bearer')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly deliveryLog: NotificationDeliveryLogService) {}

  @Get('deliveries')
  @ApiOperation({ summary: 'Journal des notifications transactionnelles (admin, destinataires masqués)' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ description: 'Liste paginée sans contenu' })
  listDeliveries(@Query() query: NotificationDeliveryQueryDto) {
    return this.deliveryLog.list(
      { status: query.status, channel: query.channel, label: query.label },
      query.page ?? 1,
      query.limit ?? 20,
    );
  }

  @Get('deliveries/:id')
  @ApiOperation({ summary: 'Détail d\'une notification journalisée, avec contenu (admin)' })
  @ApiParam({ name: 'id' })
  @ApiOkResponse({ description: 'Notification trouvée' })
  findDelivery(@Param('id') id: string) {
    return this.deliveryLog.findDetail(id);
  }
}
