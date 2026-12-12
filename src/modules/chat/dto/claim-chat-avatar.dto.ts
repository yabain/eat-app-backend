import { ApiProperty } from '@nestjs/swagger';
import { IsMongoId } from 'class-validator';

/**
 * Rattachement d'un avatar persistant existant à un autre siège du même
 * restaurant (POST /chat/positions/:positionId/claim-avatar).
 */
export class ClaimChatAvatarDto {
  @ApiProperty({ example: '665d58e63d7bfeb8f7f6172e' })
  @IsMongoId()
  avatarId: string;
}
