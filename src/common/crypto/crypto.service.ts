import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const TAG_LENGTH = 16;
const DEV_FALLBACK_KEY = 'eat-app-default-key';

@Injectable()
export class CryptoService {
  private readonly logger = new Logger(CryptoService.name);
  private readonly encryptionKey: Buffer;

  constructor(configService: ConfigService) {
    const raw = this.resolveKeyMaterial(configService);
    this.encryptionKey = createHash('sha256').update(raw).digest();
  }

  /**
   * En production, ENCRYPTION_KEY est obligatoire : aucun repli sur JWT_SECRET
   * ni sur une constante (fail-closed). Hors production, les replis sont conservés
   * pour le développement local, avec un avertissement explicite.
   */
  private resolveKeyMaterial(configService: ConfigService): string {
    const encryptionKey = configService.get<string>('ENCRYPTION_KEY');
    if (encryptionKey && encryptionKey.trim()) return encryptionKey;

    if (configService.get<string>('NODE_ENV') === 'production') {
      throw new Error('ENCRYPTION_KEY is required when NODE_ENV=production (no fallback key is allowed)');
    }

    const jwtSecret = configService.get<string>('JWT_SECRET');
    if (jwtSecret) {
      this.logger.warn('ENCRYPTION_KEY is not set: falling back to JWT_SECRET for encryption (development only).');
      return jwtSecret;
    }

    this.logger.warn('ENCRYPTION_KEY and JWT_SECRET are not set: using the built-in development key (insecure).');
    return DEV_FALLBACK_KEY;
  }

  /**
   * Chiffre un texte en AES-256-GCM.
   * Retourne une chaîne base64 au format `iv:tag:ciphertext`.
   */
  encrypt(plaintext: string): string {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, this.encryptionKey, iv);

    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    const payload = Buffer.concat([iv, tag, encrypted]);
    return payload.toString('base64');
  }

  /**
   * Déchiffre une chaîne au format `iv:tag:ciphertext` (base64).
   */
  decrypt(payload: string): string {
    const raw = Buffer.from(payload, 'base64');

    const iv = raw.subarray(0, IV_LENGTH);
    const tag = raw.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
    const encrypted = raw.subarray(IV_LENGTH + TAG_LENGTH);

    const decipher = createDecipheriv(ALGORITHM, this.encryptionKey, iv);
    decipher.setAuthTag(tag);

    return decipher.update(encrypted, undefined as any, 'utf8') + decipher.final('utf8');
  }
}