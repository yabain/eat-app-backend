import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const ORDER_MAX_ITEMS = 50;

export class OrderInputItemDto {
  @ApiProperty({ example: '665d58e63d7bfeb8f7f6172e' })
  @IsMongoId() menuItemId: string;
  @ApiProperty({ example: 2, minimum: 1 })
  @IsInt()
  @Min(1)
  quantity: number;
  @ApiPropertyOptional({
    example: '665d58e63d7bfeb8f7f61888',
    description: '_id de l\'accompagnement choisi (Category.accompaniments[i]._id).',
  })
  @IsOptional() @IsMongoId() accompanimentId?: string;
  @ApiPropertyOptional({ example: 'Riz blanc' })
  @IsOptional() @IsString() @MaxLength(200) accompanimentName?: string;
}

export class PreviewOrderDto {
  @ApiProperty({ example: '665d58e63d7bfeb8f7f6172e' })
  @IsMongoId() restaurantId: string;
  @ApiProperty({ type: [OrderInputItemDto], minItems: 1, maxItems: ORDER_MAX_ITEMS })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ORDER_MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => OrderInputItemDto)
  items: OrderInputItemDto[];
  @ApiProperty({ example: 'Douala' })
  @IsString() @MaxLength(200) city: string;
  @ApiProperty({ example: 'Akwa' })
  @IsString() @MaxLength(200) district: string;
  @ApiProperty({ example: 'Rue 123, immeuble bleu, 3e etage' })
  @IsString() @MaxLength(200) details: string;
  @ApiPropertyOptional({ example: 'WELCOME500' })
  @IsOptional() @IsString() @MaxLength(50) promoCode?: string;
  @ApiPropertyOptional({ example: 'Sans piment' })
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
