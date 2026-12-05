import { IsBoolean, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
export class UpdateDeliveryZoneDto {
  @ApiPropertyOptional({ example: 'Douala' })
  @IsOptional() @IsString() city?: string;
  @ApiPropertyOptional({ example: 'Akwa' })
  @IsOptional() @IsString() district?: string;
  @ApiPropertyOptional({ example: 'Zone centre-ville, accès rapide' })
  @IsOptional() @IsString() details?: string;
  @ApiPropertyOptional({ example: 'https://maps.google.com/?q=5.0,10.0' })
  @IsOptional() @IsString() mapLink?: string;
  @ApiPropertyOptional({ example: 1500, description: 'Tarif du jour (hors plage de nuit configurée)' })
  @IsOptional() @IsNumber() deliveryFee?: number;

  @ApiPropertyOptional({ example: 2000, nullable: true, description: 'Tarif de nuit appliqué pendant la plage configurée (null = tarif du jour)' })
  @IsOptional() @IsNumber() @Min(0) nightDeliveryFee?: number | null;
  @ApiPropertyOptional({ example: 25, description: 'Durée estimée de livraison en minutes' })
  @IsOptional() @IsNumber() time?: number;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({
    example: 'Z01',
    description: 'Identifiant logique pour regrouper les commandes vers un même livreur lors du dispatch automatique.',
  })
  @IsOptional() @IsString() zoneNumber?: string;
}
