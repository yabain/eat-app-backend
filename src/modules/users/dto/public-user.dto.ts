import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Champs publics d'un utilisateur, exposés sans authentification
 * (page de profil public, cartes d'avis, fiches produits…).
 * Ne contient aucune donnée personnelle (email, téléphone, rôle…).
 */
export class PublicUserDto {
  @ApiProperty({ example: '665d58e63d7bfeb8f7f6172e' })
  _id: string;

  @ApiPropertyOptional({ example: 'Jean' })
  firstName?: string;

  @ApiPropertyOptional({ example: 'Dupont' })
  lastName?: string;

  @ApiPropertyOptional({ example: '/uploads/profiles/avatar.png' })
  profileImage?: string | null;

  @ApiPropertyOptional({
    description: 'Liens de réseaux sociaux (web, facebook, snapchat, instagram, tiktok, linkedin)',
    example: { instagram: 'https://instagram.com/mon-profil' },
  })
  socialUrls?: Record<string, string>;

  @ApiProperty({ example: false })
  isVerified: boolean;
}
