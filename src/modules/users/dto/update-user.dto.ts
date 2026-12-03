import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsMongoId,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { UserRole } from '../../../common/enums/roles.enum';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsCmPhone, NormalizeOptionalCmPhone } from '../../../common/validators/cm-phone.validator';

/** Mêmes clés et même validation que les liens sociaux des avatars yChat. */
export class UserSocialUrlsDto {
  @ApiPropertyOptional({ example: 'https://mon-site.com' })
  @IsOptional() @IsString() @MaxLength(300)
  @Matches(/^https?:\/\/\S+$/i, { message: 'URL invalide (http/https absolu requis)' })
  web?: string;

  @ApiPropertyOptional({ example: 'https://facebook.com/mon-profil' })
  @IsOptional() @IsString() @MaxLength(300)
  @Matches(/^https?:\/\/\S+$/i, { message: 'URL invalide (http/https absolu requis)' })
  facebook?: string;

  @ApiPropertyOptional({ example: 'https://snapchat.com/add/mon-profil' })
  @IsOptional() @IsString() @MaxLength(300)
  @Matches(/^https?:\/\/\S+$/i, { message: 'URL invalide (http/https absolu requis)' })
  snapchat?: string;

  @ApiPropertyOptional({ example: 'https://instagram.com/mon-profil' })
  @IsOptional() @IsString() @MaxLength(300)
  @Matches(/^https?:\/\/\S+$/i, { message: 'URL invalide (http/https absolu requis)' })
  instagram?: string;

  @ApiPropertyOptional({ example: 'https://tiktok.com/@mon-profil' })
  @IsOptional() @IsString() @MaxLength(300)
  @Matches(/^https?:\/\/\S+$/i, { message: 'URL invalide (http/https absolu requis)' })
  tiktok?: string;

  @ApiPropertyOptional({ example: 'https://linkedin.com/in/mon-profil' })
  @IsOptional() @IsString() @MaxLength(300)
  @Matches(/^https?:\/\/\S+$/i, { message: 'URL invalide (http/https absolu requis)' })
  linkedin?: string;
}

export class UpdateUserDto {
  @ApiPropertyOptional({ example: 'Jean' })
  @IsOptional() @IsString() firstName?: string;
  @ApiPropertyOptional({ example: 'Dupont' })
  @IsOptional() @IsString() lastName?: string;
  @ApiPropertyOptional({ example: 'jean@example.com' })
  @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional({ example: 'StrongPwd@123', minLength: 6 })
  @IsOptional() @IsString() @MinLength(6) password?: string;
  @ApiPropertyOptional({ example: '691224472' })
  @NormalizeOptionalCmPhone()
  @IsOptional() @IsString() @IsCmPhone() phone?: string;
  @ApiPropertyOptional({ example: '/uploads/profiles/avatar.png' })
  @IsOptional() @IsString() profileImage?: string;
  @ApiPropertyOptional({ type: UserSocialUrlsDto, description: 'Liens de réseaux sociaux (http/https)' })
  @IsOptional() @IsObject() @ValidateNested() @Type(() => UserSocialUrlsDto)
  socialUrls?: UserSocialUrlsDto;
  @ApiPropertyOptional({ enum: UserRole, example: UserRole.MANAGER })
  @IsOptional() @IsEnum(UserRole) role?: UserRole;
  @ApiPropertyOptional({ example: '665d58e63d7bfeb8f7f6172e' })
  @Transform(({ value }) => (value === '' ? undefined : value))
  @IsOptional() @IsMongoId() restaurantId?: string;
  @ApiPropertyOptional({ example: true })
  @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({ example: true, description: 'Disponibilité pour les utilisateurs livreurs' })
  @IsOptional() @IsBoolean() isDriverAvailable?: boolean;
}
