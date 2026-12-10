/**
 * Validation des variables d'environnement au démarrage.
 *
 * Écrit en TypeScript pur (aucune dépendance de validation ajoutée). Utilisée
 * par `ConfigModule.forRoot({ validate })` : si la configuration est invalide,
 * le boot échoue avec une seule erreur listant les variables en cause.
 *
 * Sécurité : les messages n'affichent JAMAIS la valeur d'une variable, seulement
 * son nom.
 */

export const APP_NODE_ENVS = ['development', 'test', 'staging', 'production'] as const;
export type AppNodeEnv = (typeof APP_NODE_ENVS)[number];

export const JWT_SECRET_MIN_LENGTH = 32;

/** Toujours requises, quel que soit NODE_ENV. */
const ALWAYS_REQUIRED = ['MONGODB_URI', 'JWT_SECRET'] as const;

/** Requises uniquement quand NODE_ENV === 'production'. */
const PRODUCTION_REQUIRED = [
  'ENCRYPTION_KEY',
  'DIGIKUNTZ_BASE_URL',
  'DIGIKUNTZ_USER_ID',
  'DIGIKUNTZ_API_KEY',
  'DIGIKUNTZ_WEBHOOK_SECRET',
  'APP_URL',
  'FRONTEND_URL',
] as const;

type RawConfig = Record<string, unknown>;

function readString(config: RawConfig, name: string): string {
  const value = config[name];
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

/**
 * Retourne la configuration inchangée si elle est valide, sinon lève une erreur
 * unique listant toutes les anomalies (variables manquantes puis invalides).
 */
export function validate(config: RawConfig): RawConfig {
  const missing: string[] = [];
  const invalid: string[] = [];

  const rawNodeEnv = readString(config, 'NODE_ENV');
  // NODE_ENV absent ou vide = development. Toute autre valeur doit être connue :
  // les autres modules comparent `NODE_ENV === 'production'`, une faute de frappe
  // (ex. "prod") désactiverait silencieusement les garde-fous de production.
  const nodeEnv: string = rawNodeEnv || 'development';
  if (rawNodeEnv && !(APP_NODE_ENVS as readonly string[]).includes(rawNodeEnv)) {
    invalid.push(`NODE_ENV (doit valoir ${APP_NODE_ENVS.join(', ')})`);
  }

  for (const name of ALWAYS_REQUIRED) {
    if (!readString(config, name)) missing.push(name);
  }

  const jwtSecret = readString(config, 'JWT_SECRET');
  if (jwtSecret && jwtSecret.length < JWT_SECRET_MIN_LENGTH) {
    invalid.push(`JWT_SECRET (au moins ${JWT_SECRET_MIN_LENGTH} caractères)`);
  }

  if (nodeEnv === 'production') {
    for (const name of PRODUCTION_REQUIRED) {
      if (!readString(config, name)) missing.push(name);
    }
    const digikuntzBaseUrl = readString(config, 'DIGIKUNTZ_BASE_URL');
    if (digikuntzBaseUrl && !/^https:\/\//i.test(digikuntzBaseUrl)) {
      invalid.push('DIGIKUNTZ_BASE_URL (doit commencer par https://)');
    }
  }

  if (missing.length === 0 && invalid.length === 0) return config;

  const problems: string[] = [];
  if (missing.length) problems.push(`Variables d'environnement manquantes : ${missing.join(', ')}`);
  if (invalid.length) problems.push(`Variables d'environnement invalides : ${invalid.join(' ; ')}`);
  throw new Error(`Configuration invalide au démarrage. ${problems.join('. ')}.`);
}
