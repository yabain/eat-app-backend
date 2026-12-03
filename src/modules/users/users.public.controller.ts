import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { UsersService } from './users.service';
import { PublicUserDto } from './dto/public-user.dto';

/**
 * Endpoints publics (sans authentification) pour exposer le profil d'un utilisateur
 * depuis une carte d'avis, une fiche produit, etc.
 */
@ApiTags('utilisateur public')
@Controller('users/public')
export class UsersPublicController {
  constructor(private readonly usersService: UsersService) {}

  @Get(':id')
  @ApiOperation({
    summary: 'Profil public d’un utilisateur (avatar, nom, liens sociaux, certification)',
    description: 'Renvoie uniquement les champs publics du profil : aucun email, téléphone ou rôle interne.',
  })
  @ApiParam({ name: 'id', example: '665d58e63d7bfeb8f7f6172e' })
  @ApiOkResponse({ description: 'Profil public utilisateur', type: PublicUserDto })
  async publicProfile(@Param('id') id: string) {
    const user = await this.usersService.findOne(id);
    if (!user) {
      throw new Error('User not found');
    }
    return {
      _id: user._id.toString(),
      firstName: user.firstName,
      lastName: user.lastName,
      profileImage: user.profileImage || null,
      socialUrls: user.socialUrls || {},
      isVerified: !!user.isVerified,
    } as PublicUserDto;
  }
}
