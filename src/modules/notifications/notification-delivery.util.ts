/** Nombre maximal de tentatives automatiques : 1 envoi initial + 1 relance. */
export const NOTIFICATION_MAX_ATTEMPTS = 2;
export const NOTIFICATION_RETRY_DELAY_DEFAULT_MINUTES = 10;
export const NOTIFICATION_ERROR_MAX_LENGTH = 500;
export const SMTP_NOT_CONFIGURED_MESSAGE = 'SMTP is not configured';

/**
 * Masque un destinataire (téléphone ou email) : on garde les 2 premiers et
 * les 2 derniers caractères. Ne jamais journaliser une valeur brute.
 */
export function maskRecipient(value: string | null | undefined): string {
  const text = String(value ?? '').trim();
  if (!text) return '[none]';
  if (text.length <= 4) return '****';
  return `${text.slice(0, 2)}${'*'.repeat(text.length - 4)}${text.slice(-2)}`;
}

const EMAIL_PATTERN = /[^\s@<>"'()]+@[^\s@<>"'()]+\.[^\s@<>"'()]+/g;
const PHONE_CANDIDATE_PATTERN = /\+?\d[\d\s.-]{6,}\d/g;

/**
 * Masque les emails et numéros de téléphone présents dans un texte libre
 * (labels de tâche, messages d'erreur fournis par SMTP ou la passerelle).
 */
export function maskPersonalData(text: string): string {
  return String(text ?? '')
    .replace(EMAIL_PATTERN, (match) => maskRecipient(match))
    .replace(PHONE_CANDIDATE_PATTERN, (match) => {
      const digits = match.replace(/\D/g, '');
      return digits.length >= 8 ? maskRecipient(match.trim()) : match;
    });
}

/**
 * Produit un message d'erreur sûr pour la base et les logs : secrets
 * retirés, données personnelles masquées, espaces compactés, 500 caractères max.
 */
export function sanitizeErrorMessage(error: unknown, secrets: Array<string | undefined> = []): string {
  const raw = error && typeof error === 'object' && 'message' in error && (error as any).message
    ? String((error as any).message)
    : String(error ?? '');
  let message = raw;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) message = message.split(secret).join('[redacted]');
  }
  message = maskPersonalData(message).replace(/\s+/g, ' ').trim();
  if (!message) message = 'Unknown error';
  return message.length > NOTIFICATION_ERROR_MAX_LENGTH
    ? `${message.slice(0, NOTIFICATION_ERROR_MAX_LENGTH - 3)}...`
    : message;
}

/**
 * Délai de relance en minutes, depuis NOTIFICATION_RETRY_DELAY_MINUTES.
 * Valeur par défaut 10, minimum 1.
 */
export function resolveRetryDelayMinutes(raw: unknown): number {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return NOTIFICATION_RETRY_DELAY_DEFAULT_MINUTES;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return NOTIFICATION_RETRY_DELAY_DEFAULT_MINUTES;
  return Math.max(1, Math.floor(parsed));
}
