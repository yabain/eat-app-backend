import { validate } from './env.validation';

const JWT = 'x'.repeat(32);
const SECRET_VALUE = 'super-secret-value-that-must-not-leak';

const PRODUCTION_ENV = {
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb://db.example.internal/eat',
  JWT_SECRET: JWT,
  ENCRYPTION_KEY: 'k'.repeat(32),
  DIGIKUNTZ_BASE_URL: 'https://api.digikuntz.example',
  DIGIKUNTZ_USER_ID: 'user-1',
  DIGIKUNTZ_API_KEY: 'api-key-1',
  DIGIKUNTZ_WEBHOOK_SECRET: 'webhook-1',
  APP_URL: 'https://api.example.com',
  FRONTEND_URL: 'https://app.example.com',
};

describe('validate (env)', () => {
  it('accepte une configuration de développement minimale (NODE_ENV absent)', () => {
    const config = { MONGODB_URI: 'mongodb://localhost/eat', JWT_SECRET: JWT };

    expect(validate(config)).toBe(config);
  });

  it('traite NODE_ENV vide comme développement', () => {
    expect(() => validate({ NODE_ENV: '', MONGODB_URI: 'mongodb://localhost/eat', JWT_SECRET: JWT })).not.toThrow();
  });

  it('production : liste toutes les variables manquantes, sans jamais afficher de valeur', () => {
    const config = { ...PRODUCTION_ENV, JWT_SECRET: SECRET_VALUE.padEnd(40, '_'), ENCRYPTION_KEY: '', APP_URL: undefined };
    delete (config as any).DIGIKUNTZ_API_KEY;

    let thrown: Error | undefined;
    try {
      validate(config as any);
    } catch (err) {
      thrown = err as Error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown!.message).toContain('ENCRYPTION_KEY');
    expect(thrown!.message).toContain('DIGIKUNTZ_API_KEY');
    expect(thrown!.message).toContain('APP_URL');
    expect(thrown!.message).not.toContain('FRONTEND_URL');
    expect(thrown!.message).not.toContain(SECRET_VALUE);
  });

  it('production : accepte une configuration complète', () => {
    expect(() => validate({ ...PRODUCTION_ENV })).not.toThrow();
  });

  it('production : rejette DIGIKUNTZ_BASE_URL qui n’est pas en https', () => {
    expect(() =>
      validate({ ...PRODUCTION_ENV, DIGIKUNTZ_BASE_URL: 'http://api.digikuntz.example' }),
    ).toThrow(/DIGIKUNTZ_BASE_URL/);
  });

  it('rejette un NODE_ENV inconnu sans répéter sa valeur', () => {
    let thrown: Error | undefined;
    try {
      validate({ NODE_ENV: 'prod-typo-xyz', MONGODB_URI: 'mongodb://localhost/eat', JWT_SECRET: JWT });
    } catch (err) {
      thrown = err as Error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown!.message).toContain('NODE_ENV');
    expect(thrown!.message).not.toContain('prod-typo-xyz');
  });

  it('accepte chaque NODE_ENV connu', () => {
    for (const nodeEnv of ['development', 'test', 'staging']) {
      expect(() =>
        validate({ NODE_ENV: nodeEnv, MONGODB_URI: 'mongodb://localhost/eat', JWT_SECRET: JWT }),
      ).not.toThrow();
    }
  });

  it('rejette un JWT_SECRET trop court (sans afficher la valeur)', () => {
    let thrown: Error | undefined;
    try {
      validate({ MONGODB_URI: 'mongodb://localhost/eat', JWT_SECRET: 'short-secret-value' });
    } catch (err) {
      thrown = err as Error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown!.message).toContain('JWT_SECRET');
    expect(thrown!.message).not.toContain('short-secret-value');
  });

  it('liste MONGODB_URI et JWT_SECRET quand ils sont absents, même hors production', () => {
    expect(() => validate({})).toThrow(/MONGODB_URI, JWT_SECRET/);
  });

  it('rejette MONGODB_URI vide ou composé d’espaces', () => {
    expect(() => validate({ MONGODB_URI: '   ', JWT_SECRET: JWT })).toThrow(/MONGODB_URI/);
  });
});
