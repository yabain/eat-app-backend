import { PlatformSettingsService } from './platform-settings.service';

const ENCRYPTED = 'ZW5jcnlwdGVkLXBhc3N3b3JkLWJsb2I=';
const GATEWAY_URL = 'http://wa-gateway.internal:3000';

function settingsDoc(data: Record<string, any>) {
  // Simule un document Mongoose : toObject() + accès direct aux sous-documents.
  return { toObject: () => JSON.parse(JSON.stringify(data)), whatsappGateway: data.whatsappGateway };
}

describe('PlatformSettingsService — visibilité de la passerelle WhatsApp', () => {
  let model: { findOne: jest.Mock };
  let service: PlatformSettingsService;

  const stored = {
    key: 'public',
    contact: { supportPhone: '600000000' },
    socialLinks: [],
    partners: [],
    testimonials: [],
    merlin: { enabled: true, visible: true, openRouterApiKey: 'enc-openrouter', temperature: 0.5, reasoningLevel: 'low' },
    whatsappGateway: { url: GATEWAY_URL, encryptedPassword: ENCRYPTED },
  };

  beforeEach(() => {
    model = { findOne: jest.fn().mockResolvedValue(settingsDoc(stored)) };
    service = new PlatformSettingsService(model as any, {} as any);
  });

  it('getPublicSettings ne renvoie jamais whatsappGateway, ni l’URL ni le mot de passe chiffré', async () => {
    const result = await service.getPublicSettings();

    expect(result).not.toHaveProperty('whatsappGateway');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(ENCRYPTED);
    expect(serialized).not.toContain(GATEWAY_URL);
    expect(serialized).not.toContain('enc-openrouter');
  });

  it('getPublicSettings conserve les paramètres utiles au site (contact, merlin sans clé)', async () => {
    const result: any = await service.getPublicSettings();

    expect(result.contact.supportPhone).toBe('600000000');
    expect(result.merlin).toEqual({
      enabled: true,
      visible: true,
      logo: '',
      welcomeImage: '',
      temperature: 0.5,
      reasoningLevel: 'low',
    });
  });

  it('getAdminSettings renvoie { url, hasPassword } sans le secret chiffré', async () => {
    const result: any = await service.getAdminSettings();

    expect(result.whatsappGateway).toEqual({ url: GATEWAY_URL, hasPassword: true });
    expect(JSON.stringify(result)).not.toContain(ENCRYPTED);
  });

  it('getWhatsappGateway (admin, route dédiée) reste fonctionnel', async () => {
    await expect(service.getWhatsappGateway()).resolves.toEqual({
      url: GATEWAY_URL,
      hasPassword: true,
    });
  });
});
