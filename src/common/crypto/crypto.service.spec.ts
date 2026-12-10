import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CryptoService } from './crypto.service';

function configFrom(values: Record<string, string | undefined>) {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

describe('CryptoService — clé de chiffrement', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('production sans ENCRYPTION_KEY : refuse de démarrer (aucun repli sur JWT_SECRET)', () => {
    expect(
      () =>
        new CryptoService(
          configFrom({ NODE_ENV: 'production', JWT_SECRET: 'j'.repeat(40) }),
        ),
    ).toThrow(/ENCRYPTION_KEY is required/);
  });

  it('production avec ENCRYPTION_KEY vide ou blanc : refuse de démarrer', () => {
    expect(
      () => new CryptoService(configFrom({ NODE_ENV: 'production', ENCRYPTION_KEY: '   ' })),
    ).toThrow(/ENCRYPTION_KEY is required/);
  });

  it('production avec ENCRYPTION_KEY : chiffre et déchiffre sans avertissement', () => {
    const service = new CryptoService(
      configFrom({ NODE_ENV: 'production', ENCRYPTION_KEY: 'k'.repeat(32) }),
    );

    expect(service.decrypt(service.encrypt('secret-api-key'))).toBe('secret-api-key');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('développement sans ENCRYPTION_KEY : repli sur JWT_SECRET avec avertissement', () => {
    const jwt = 'j'.repeat(40);
    const service = new CryptoService(configFrom({ NODE_ENV: 'development', JWT_SECRET: jwt }));

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('ENCRYPTION_KEY is not set'));
    // Le repli dérive la clé exactement comme avant : une donnée chiffrée via JWT_SECRET
    // reste déchiffrable quand ENCRYPTION_KEY vaut cette même valeur.
    const explicit = new CryptoService(configFrom({ NODE_ENV: 'development', ENCRYPTION_KEY: jwt }));
    expect(explicit.decrypt(service.encrypt('value'))).toBe('value');
  });

  it('développement sans aucune clé : repli constant avec avertissement', () => {
    const service = new CryptoService(configFrom({}));

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('built-in development key'));
    expect(service.decrypt(service.encrypt('value'))).toBe('value');
  });

  it('NODE_ENV absent est traité comme développement (pas d’erreur)', () => {
    expect(() => new CryptoService(configFrom({ JWT_SECRET: 'j'.repeat(40) }))).not.toThrow();
  });
});
