import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsMongoId,
  Min,
  ValidateNested,
} from 'class-validator';

/** Réglage d'une catégorie globale pour le restaurant courant. */
export class RestaurantCategorySettingItemDto {
  @ApiProperty({ example: '665d58e63d7bfeb8f7f6172e' })
  @IsMongoId()
  categoryId: string;

  @ApiProperty({
    example: true,
    description:
      'Catégorie visible sur la page de commande du restaurant (livraison et commande sur place).',
  })
  @IsBoolean()
  isVisible: boolean;

  @ApiProperty({
    example: 0,
    minimum: 0,
    description: "Position dans l'ordre d'affichage du menu du restaurant.",
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  order: number;
}

/**
 * Remplace l'intégralité des réglages de catégories du restaurant.
 * Les catégories absentes du tableau repassent au comportement par défaut
 * (visible, ordre global).
 */
export class UpdateRestaurantCategorySettingsDto {
  @ApiProperty({ type: [RestaurantCategorySettingItemDto] })
  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique((item: RestaurantCategorySettingItemDto) => item.categoryId)
  @ValidateNested({ each: true })
  @Type(() => RestaurantCategorySettingItemDto)
  categories: RestaurantCategorySettingItemDto[];
}
