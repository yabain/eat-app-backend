import { Body, Controller, Get, HttpStatus, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../common/enums/roles.enum';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { BalancesService } from './balances.service';
import { AdminBalanceOperationDto } from './dto/admin-balance-operation.dto';
import { CreateWithdrawalDto } from './dto/create-withdrawal.dto';
import { UpdateWithdrawalStatusDto } from './dto/update-withdrawal-status.dto';

@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiTags('balances')
@Controller('balances')
export class BalancesController {
  constructor(private readonly service: BalancesService) {}

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.DRIVER)
  @Get('my')
  @ApiOperation({ summary: 'Solde disponible selon le rôle connecté' })
  summary(@Req() req: any) { return this.service.summary(req.user); }

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.DRIVER)
  @Get('transactions/my')
  @ApiOperation({ summary: 'Transactions de solde du compte connecté' })
  transactions(@Req() req: any, @Query() query: PaginationQueryDto) {
    return this.service.transactions(req.user, query.page, query.limit);
  }

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.EMPLOYEE, UserRole.DRIVER)
  @Get('ledger')
  @ApiOperation({
    summary: 'Journal unifié des paiements, mouvements de solde et retraits selon le rôle',
  })
  ledger(
    @Req() req: any,
    @Query() query: PaginationQueryDto,
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.service.ledger(req.user, query.page, query.limit, { q, status, type, from, to });
  }

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.DRIVER)
  @Get('withdrawals/my')
  @ApiOperation({ summary: 'Demandes de retrait du compte connecté' })
  withdrawals(@Req() req: any, @Query() query: PaginationQueryDto) {
    return this.service.withdrawals(req.user, query.page, query.limit);
  }

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.DRIVER)
  @Post('withdrawals')
  @ApiOperation({
    summary: 'Initier un retrait du solde système, restaurant ou livreur vers Mobile Money',
    description:
      "Le retrait et le débit du solde sont enregistrés avant l'appel au provider. Une `idempotencyKey` optionnelle protège des doublons ; sans clé, un retrait identique non résolu est renvoyé au lieu d'en créer un second.",
  })
  withdraw(@Req() req: any, @Body() dto: CreateWithdrawalDto) { return this.service.createWithdrawal(req.user, dto); }

  @Roles(UserRole.ADMIN)
  @Patch('withdrawals/:id/status')
  @ApiOperation({
    summary: 'Traiter une demande de retrait (admin)',
    description: 'Passe une demande à paid, rejected ou failed. Les statuts rejected/failed recréditent automatiquement le solde concerné une seule fois. Une transition ignorée (déjà payée) renvoie 409.',
  })
  updateWithdrawalStatus(@Req() req: any, @Param('id') id: string, @Body() dto: UpdateWithdrawalStatusDto) {
    return this.service.updateWithdrawalStatus(id, dto, req.user);
  }


  @Roles(UserRole.ADMIN)
  @Get('admin/withdrawals/reconciliation')
  @ApiOperation({
    summary: 'Lister les retraits nécessitant une réconciliation manuelle',
    description:
      'Retraits dont les fonds sont retenus (unverified_timeout, idempotency_in_progress, manual_reconciliation_required) ou dont un succès provider est arrivé après remboursement (lateProviderSuccessAt).',
  })
  listWithdrawalsForReconciliation(@Query() query: PaginationQueryDto) {
    return this.service.listWithdrawalsForReconciliation(query.page, query.limit);
  }

  @Roles(UserRole.ADMIN)
  @Post('admin/reconcile')
  @ApiOperation({
    summary: 'Forcer la réconciliation des soldes (admin)',
    description:
      "Recalcule la collection `Balance` à partir de la somme de chaque `BalanceTransaction` du compte concerné. À utiliser après un correctif ou une migration pour resynchroniser immédiatement sans attendre le cron de 5 min.",
  })
  async triggerBalancesReconciliation() {
    await this.service.runBalancesBackfill();
    return { ok: true };
  }

  @Roles(UserRole.ADMIN)
  @Get('drivers/:driverId')
  @ApiOperation({ summary: 'Consulter le solde d’un livreur (admin)' })
  driverBalance(@Req() req: any, @Param('driverId') driverId: string) {
    return this.service.driverBalance(driverId, req.user);
  }

  @Roles(UserRole.ADMIN)
  @Get('restaurants/:restaurantId')
  @ApiOperation({ summary: 'Consulter le solde d’un restaurant (admin)' })
  restaurantBalance(@Req() req: any, @Param('restaurantId') restaurantId: string) {
    return this.service.restaurantBalance(restaurantId, req.user);
  }

  @Roles(UserRole.ADMIN)
  @Post('drivers/:driverId/credit')
  @ApiOperation({ summary: 'Créditer le solde d’un livreur depuis le solde principal' })
  creditDriver(@Req() req: any, @Param('driverId') driverId: string, @Body() dto: AdminBalanceOperationDto) {
    return this.service.creditDriver(driverId, dto, req.user);
  }

  @Roles(UserRole.ADMIN)
  @Post('drivers/:driverId/debit')
  @ApiOperation({ summary: 'Débiter le solde d’un livreur (admin)' })
  debitDriver(@Req() req: any, @Param('driverId') driverId: string, @Body() dto: AdminBalanceOperationDto) {
    return this.service.debitDriver(driverId, dto, req.user);
  }

  @Roles(UserRole.ADMIN)
  @Post('restaurants/:restaurantId/credit')
  @ApiOperation({ summary: 'Créditer le solde d’un restaurant depuis le solde principal' })
  creditRestaurant(@Req() req: any, @Param('restaurantId') restaurantId: string, @Body() dto: AdminBalanceOperationDto) {
    return this.service.creditRestaurant(restaurantId, dto, req.user);
  }

  @Roles(UserRole.ADMIN)
  @Post('restaurants/:restaurantId/debit')
  @ApiOperation({ summary: 'Débiter le solde d’un restaurant (admin)' })
  debitRestaurant(@Req() req: any, @Param('restaurantId') restaurantId: string, @Body() dto: AdminBalanceOperationDto) {
    return this.service.debitRestaurant(restaurantId, dto, req.user);
  }
}

@ApiTags('balances')
@Controller('balances')
export class BalancesWebhookController {
  constructor(private readonly service: BalancesService) {}

  @Post('withdrawals/:id/webhook/digikuntz')
  @ApiOperation({
    summary: 'Webhook DigiKuntz pour actualiser un retrait',
    description:
      "Le payload n'est qu'un déclencheur : le statut est relu côté DigiKuntz avant toute transition. Si DigiKuntz ne confirme pas, aucun changement d'état n'est appliqué et la réponse est 202 (réconciliation par le cron).",
  })
  async processDigikuntzWithdrawalWebhook(
    @Param('id') id: string,
    @Body() payload: any,
    @Res({ passthrough: true }) res: Response,
    @Query('token') token?: string,
  ) {
    const result: any = await this.service.processDigikuntzWithdrawalWebhook(id, payload, token);
    if (result?.applied === false) res.status(HttpStatus.ACCEPTED);
    return result;
  }
}
