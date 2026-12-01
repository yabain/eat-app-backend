import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class VerifyUserDto {
  /** Certifier (true) ou retirer la certification (false). */
  @ApiProperty({ example: true })
  @IsBoolean()
  isVerified: boolean;
}