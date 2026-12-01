/**
 * Helpers purs de la page de partage (aperçu WhatsApp / réseaux sociaux).
 * Sans dépendance Nest ni base de données, pour rester testables isolément.
 */

export const SHARE_SITE_NAME = 'Eat';
export const SHARE_DEFAULT_DESCRIPTION = 'Commandez sur Eat';
export const SHARE_DESCRIPTION_MAX_LENGTH = 160;

const OBJECT_ID_PATTERN = /^[a-fA-F0-9]{24}$/;

export interface SharePageInput {
  /** Nom du produit ou du restaurant (texte brut, échappé au rendu). */
  title: string;
  /** Description brute, éventuellement vide. */
  description?: string | null;
  /** URL absolue de l'image d'aperçu. */
  imageUrl: string;
  /** URL publique de la page SPA, vers laquelle on redirige les humains. */
  pageUrl: string;
}

export function isObjectIdString(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID_PATTERN.test(value);
}

/** Échappe les caractères HTML dangereux (texte et valeurs d'attributs). */
export function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Représentation JS sûre d'une chaîne, à insérer dans un bloc <script>. */
export function toJsStringLiteral(value: string): string {
  return JSON.stringify(String(value)).replace(
    /[<>&\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** Normalise les espaces (retours ligne, tabulations, espaces multiples). */
export function normalizeText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Description d'aperçu : espaces normalisés, tronquée à ~160 caractères
 * (comptés en code points pour ne pas casser un emoji), sinon libellé générique.
 */
export function buildShareDescription(value: unknown): string {
  const text = normalizeText(value);
  if (!text) return SHARE_DEFAULT_DESCRIPTION;
  const chars = Array.from(text);
  if (chars.length <= SHARE_DESCRIPTION_MAX_LENGTH) return text;
  return `${chars.slice(0, SHARE_DESCRIPTION_MAX_LENGTH - 1).join('').trimEnd()}…`;
}

/**
 * Transforme un chemin d'image en URL absolue http(s).
 * - URL absolue http(s) : retournée telle quelle (validée).
 * - Chemin relatif (`/uploads/...`) : préfixé par l'URL publique du backend (APP_URL).
 * - Tout le reste (vide, schéma javascript:/data:, relatif sans APP_URL) : null.
 */
export function resolveAbsoluteImageUrl(raw: unknown, backendUrl: string): string | null {
  const value = String(raw ?? '').trim();
  if (!value) return null;

  let candidate: string;
  if (value.startsWith('/')) {
    if (!backendUrl) return null;
    candidate = `${backendUrl}${value}`;
  } else if (/^https?:\/\//i.test(value)) {
    candidate = value;
  } else {
    return null;
  }

  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Première image résolvable parmi les candidats, sinon l'image par défaut. */
export function pickImageUrl(candidates: unknown[], backendUrl: string, defaultImageUrl: string): string {
  for (const candidate of candidates) {
    const resolved = resolveAbsoluteImageUrl(candidate, backendUrl);
    if (resolved) return resolved;
  }
  return defaultImageUrl;
}

/** Rend la page HTML minimale : balises Open Graph/Twitter + redirection vers la SPA. */
export function renderSharePage(input: SharePageInput): string {
  const title = escapeHtml(normalizeText(input.title) || SHARE_SITE_NAME);
  const description = escapeHtml(buildShareDescription(input.description));
  const image = escapeHtml(input.imageUrl);
  const pageUrl = escapeHtml(input.pageUrl);
  const secureImageTag = input.imageUrl.startsWith('https://')
    ? `\n    <meta property="og:image:secure_url" content="${image}">`
    : '';

  return `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
    <meta name="description" content="${description}">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="${escapeHtml(SHARE_SITE_NAME)}">
    <meta property="og:title" content="${title}">
    <meta property="og:description" content="${description}">
    <meta property="og:url" content="${pageUrl}">
    <meta property="og:image" content="${image}">${secureImageTag}
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${title}">
    <meta name="twitter:description" content="${description}">
    <meta name="twitter:image" content="${image}">
    <meta http-equiv="refresh" content="0; url=${pageUrl}">
  </head>
  <body>
    <p><a href="${pageUrl}">${title}</a></p>
    <script>location.replace(${toJsStringLiteral(input.pageUrl)});</script>
  </body>
</html>
`;
}
