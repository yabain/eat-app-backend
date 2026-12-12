import { onSiteOrderConfirmedWhatsappTemplate } from '../../whatsapp/templates';
import { onSiteOrderConfirmedTemplate } from './on-site-order-confirmed.template';

const BASE = {
  orderNumber: 'ORD-ONSITE-1',
  restaurantName: 'Chez Flambel',
  tableLabel: 'Table 3',
  seatLabel: 'Siège 1',
  total: 2500,
  items: [
    { name: 'Poulet DG', quantity: 2, subtotal: 2000 },
    { name: 'Eau minérale', quantity: 1, subtotal: 500 },
  ],
};

describe('onSiteOrderConfirmed templates — confirmation client', () => {
  it('WhatsApp : confirmation, table/siège, articles, total et « servi d\'ici peu »', () => {
    const text = onSiteOrderConfirmedWhatsappTemplate(BASE);

    expect(text).toContain('*Commande confirmée*');
    expect(text).toContain('_ORD-ONSITE-1_');
    expect(text).toContain('chez *Chez Flambel*');
    expect(text).toContain('Table: _Table 3_');
    expect(text).toContain('Siège: _Siège 1_');
    expect(text).toContain(`Total: *${Number(2500).toLocaleString('fr-FR')} XAF*`);
    expect(text).toContain('2 x Poulet DG');
    expect(text).toContain("Vous serez servi d'ici peu.");
  });

  it('WhatsApp sans table/siège : aucune ligne Table/Siège', () => {
    const text = onSiteOrderConfirmedWhatsappTemplate({ ...BASE, tableLabel: undefined, seatLabel: undefined });

    expect(text).not.toContain('Table:');
    expect(text).not.toContain('Siège:');
  });

  it('Email : sujet dédié, intro « servi d\'ici peu » et détail complet', () => {
    const mail = onSiteOrderConfirmedTemplate(BASE);

    expect(mail.subject).toBe('Commande sur place confirmée - ORD-ONSITE-1');
    expect(mail.html).toContain('Commande confirmée');
    expect(mail.html).toContain('Vous serez servi d’ici peu.');
    expect(mail.html).toContain('Table 3');
    expect(mail.html).toContain('Siège 1');
    expect(mail.html).toContain('Poulet DG');
    expect(mail.html).toContain('2500 XAF');
  });
});
