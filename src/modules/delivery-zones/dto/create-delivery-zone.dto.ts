import { IsBoolean, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
export class CreateDeliveryZoneDto {
  @ApiProperty({ example: 'Douala' })
  @IsString() city: string;
  @ApiProperty({ example: 'Akwa' })
  @IsString() district: string;
  @ApiPropertyOptional({ example: 'Zone centre-ville, accès rapide' })
  @IsOptional() @IsString() details?: string;
  @ApiPropertyOptional({ example: 'https://maps.google.com/?q=5.0,10.0' })
  @IsOptional() @IsString() mapLink?: string;
  @ApiProperty({ example: 1500, description: 'Tarif du jour (hors 20h30–8h00)' })
  @IsNumber() deliveryFee: number;

  @ApiPropertyOptional({ example: 2000, description: 'Tarif de nuit appliqué de 20h30 à 8h00' })
  @IsOptional() @IsNumber() @Min(0) nightDeliveryFee?: number;
  @ApiProperty({ example: 25, description: 'Durée estimée de livraison en minutes' })
  @IsNumber() time: number;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({
    example: 'Z01',
    description: 'Identifiant logique pour regrouper les commandes vers un même livreur lors du dispatch automatique.',
  })
  @IsOptional() @IsString() zoneNumber?: string;
}
