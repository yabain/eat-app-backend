import { Controller, Get, Param, Res } from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { ShareService } from './share.service';

/** Aperçus publics, sans donnée personnelle : cache court côté robots et proxys. */
const SHARE_CACHE_CONTROL = 'public, max-age=300';

@ApiTags('share')
@Controller('share')
export class ShareController {
  constructor(private readonly shareService: ShareService) {}

  @Get('menu-item/:id')
  @ApiOperation({
    summary: 'Page de partage HTML (Open Graph) d’un plat actif',
    description:
      'Destinée aux robots (WhatsApp, réseaux sociaux) via le reverse proxy. Les humains sont redirigés vers la SPA.',
  })
  @ApiParam({ name: 'id', example: '6a3be394fa3a5873b135fa1a' })
  @ApiProduces('text/html')
  @ApiOkResponse({ description: 'Page HTML avec balises Open Graph et Twitter' })
  @ApiNotFoundResponse({ description: 'Plat introuvable, inactif ou restaurant inactif' })
  async menuItem(@Param('id') id: string, @Res() res: Response) {
    const html = await this.shareService.renderMenuItemPage(id);
    this.sendHtml(res, html);
  }

  @Get('restaurant/:id')
  @ApiOperation({
    summary: 'Page de partage HTML (Open Graph) d’un restaurant actif',
    description:
      'Destinée aux robots (WhatsApp, réseaux sociaux) via le reverse proxy. Les humains sont redirigés vers la SPA.',
  })
  @ApiParam({ name: 'id', example: '69e69824b861e3b12dd6f211' })
  @ApiProduces('text/html')
  @ApiOkResponse({ description: 'Page HTML avec balises Open Graph et Twitter' })
  @ApiNotFoundResponse({ description: 'Restaurant introuvable ou inactif' })
  async restaurant(@Param('id') id: string, @Res() res: Response) {
    const html = await this.shareService.renderRestaurantPage(id);
    this.sendHtml(res, html);
  }

  /** Posé uniquement en cas de succès : une erreur 404 n'est jamais mise en cache. */
  private sendHtml(res: Response, html: string) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', SHARE_CACHE_CONTROL);
    res.send(html);
  }
}
