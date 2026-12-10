import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../common/enums/roles.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import {
  CreatePartnerDto,
  CreateTestimonialDto,
  UpdatePartnerDto,
  UpdatePlatformSettingsDto,
  UpdateTestimonialDto,
  UpdateWhatsappGatewayDto,
} from './dto/platform-settings.dto';
import { PlatformSettingsService } from './platform-settings.service';

@ApiTags('platform-settings')
@Controller('platform-settings')
export class PlatformSettingsController {
  constructor(private readonly settingsService: PlatformSettingsService) {}

  @Get('public')
  @ApiOperation({ summary: 'Récupérer les paramètres publics de la plateforme' })
  @ApiOkResponse({ description: 'Paramètres publics, contacts, réseaux sociaux et partenaires' })
  getPublicSettings() {
    return this.settingsService.getPublicSettings();
  }

  @Get('ordering-window')
  @ApiOperation({
    summary: 'Statut courant de la fenêtre de service (public)',
    description:
      "Retourne `{ startHour, endHour, timezone, isCurrentlyOpen, currentHour, checkedAt }`. Utilisé par le frontend pour griser les restaurants et empêcher la commande hors période, et par le backend pour la même vérification.",
  })
  @ApiOkResponse({ description: 'Statut ouvert/fermé calculé en temps réel' })
  getOrderingWindow() {
    return this.settingsService.getOrderingWindow();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('bearer')
  @Get()
  @ApiOperation({ summary: 'Récupérer les paramètres de la plateforme (admin)' })
  @ApiOkResponse({ description: 'Paramètres complets de la plateforme (passerelle WhatsApp : url et hasPassword, jamais le secret)' })
  getAdminSettings() {
    return this.settingsService.getAdminSettings();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('bearer')
  @Patch()
  @ApiOperation({ summary: 'Mettre à jour les paramètres contact et réseaux sociaux (admin)' })
  @ApiBody({ type: UpdatePlatformSettingsDto })
  @ApiOkResponse({ description: 'Paramètres mis à jour' })
  updateSettings(@Body() dto: UpdatePlatformSettingsDto) {
    return this.settingsService.updateSettings(dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('bearer')
  @Post('partners')
  @ApiOperation({ summary: 'Ajouter un partenaire (admin)' })
  @ApiBody({ type: CreatePartnerDto })
  @ApiOkResponse({ description: 'Partenaire ajouté' })
  addPartner(@Body() dto: CreatePartnerDto) {
    return this.settingsService.addPartner(dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('bearer')
  @Patch('partners/:partnerId')
  @ApiOperation({ summary: 'Mettre à jour un partenaire (admin)' })
  @ApiParam({ name: 'partnerId', example: '665d58e63d7bfeb8f7f6172e' })
  @ApiBody({ type: UpdatePartnerDto })
  @ApiOkResponse({ description: 'Partenaire mis à jour' })
  updatePartner(@Param('partnerId') partnerId: string, @Body() dto: UpdatePartnerDto) {
    return this.settingsService.updatePartner(partnerId, dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('bearer')
  @Delete('partners/:partnerId')
  @ApiOperation({ summary: 'Supprimer un partenaire (admin)' })
  @ApiParam({ name: 'partnerId', example: '665d58e63d7bfeb8f7f6172e' })
  @ApiOkResponse({ description: 'Partenaire supprimé' })
  deletePartner(@Param('partnerId') partnerId: string) {
    return this.settingsService.deletePartner(partnerId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('bearer')
  @Post('testimonials')
  @ApiOperation({ summary: 'Ajouter un témoignage (admin)' })
  @ApiBody({ type: CreateTestimonialDto })
  @ApiOkResponse({ description: 'Témoignage ajouté' })
  addTestimonial(@Body() dto: CreateTestimonialDto) {
    return this.settingsService.addTestimonial(dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('bearer')
  @Patch('testimonials/:testimonialId')
  @ApiOperation({ summary: 'Mettre à jour un témoignage (admin)' })
  @ApiParam({ name: 'testimonialId', example: '665d58e63d7bfeb8f7f6172e' })
  @ApiBody({ type: UpdateTestimonialDto })
  @ApiOkResponse({ description: 'Témoignage mis à jour' })
  updateTestimonial(
    @Param('testimonialId') testimonialId: string,
    @Body() dto: UpdateTestimonialDto,
  ) {
    return this.settingsService.updateTestimonial(testimonialId, dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('bearer')
  @Delete('testimonials/:testimonialId')
  @ApiOperation({ summary: 'Supprimer un témoignage (admin)' })
  @ApiParam({ name: 'testimonialId', example: '665d58e63d7bfeb8f7f6172e' })
  @ApiOkResponse({ description: 'Témoignage supprimé' })
  deleteTestimonial(@Param('testimonialId') testimonialId: string) {
    return this.settingsService.deleteTestimonial(testimonialId);
  }

  // ── WhatsApp Gateway ─────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('bearer')
  @Get('whatsapp-gateway')
  @ApiOperation({ summary: 'Récupérer la configuration WhatsApp gateway (admin)' })
  @ApiOkResponse({ description: 'URL et indication si un mot de passe est défini' })
  getWhatsappGateway() {
    return this.settingsService.getWhatsappGateway();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth('bearer')
  @Patch('whatsapp-gateway')
  @ApiOperation({ summary: 'Mettre à jour la configuration WhatsApp gateway (admin)' })
  @ApiBody({ type: UpdateWhatsappGatewayDto })
  @ApiOkResponse({ description: 'Configuration mise à jour' })
  updateWhatsappGateway(@Body() dto: UpdateWhatsappGatewayDto) {
    return this.settingsService.updateWhatsappGateway(dto);
  }
}
