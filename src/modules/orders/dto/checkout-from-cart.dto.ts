import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CheckoutFromCartDto {
  @ApiProperty({ example: 'Douala' })
  @IsString()
  @MaxLength(200)
  city: string;

  @ApiProperty({ example: 'Akwa' })
  @IsString()
  @MaxLength(200)
  district: string;

  @ApiProperty({ example: 'Rue 123, immeuble bleu, 3e etage' })
  @IsString()
  @MaxLength(200)
  details: string;

  @ApiPropertyOptional({ example: 'WELCOME500' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  promoCode?: string;

  @ApiPropertyOptional({ example: 'Sans piment' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
