import { restaurantOrderConfirmedWhatsappTemplate } from '../../common/whatsapp/templates';
import { restaurantOrderConfirmedTemplate } from '../../common/email/templates/restaurant-order-confirmed.template';

const BASE = {
  orderNumber: 'ORD-1',
  restaurantName: 'Chez Flambel',
  clientName: 'Jean Dupont',
  clientPhone: '+237699123456',
  total: 2500,
  items: [
    { name: 'Poulet DG', quantity: 2, subtotal: 2000 },
    { name: 'Eau minérale', quantity: 1, subtotal: 500 },
  ],
};

describe('restaurantOrderConfirmed templates — libellés payé / sur place', () => {
  describe('WhatsApp', () => {
    it('paid=false : titre « Nouvelle commande sur place », TOTAL, Table et Siège présents', () => {
      const text = restaurantOrderConfirmedWhatsappTemplate({
        ...BASE,
        paid: false,
        tableLabel: 'Table 3',
        seatLabel: 'Siège 1',
      });

      expect(text).toContain('*Nouvelle commande sur place*');
      expect(text).not.toContain('*Nouvelle commande payée*');
      expect(text).toContain(`Total: *${Number(2500).toLocaleString('fr-FR')} XAF*`);
      expect(text).toContain('Table: _Table 3_');
      expect(text).toContain('Siège: _Siège 1_');
      // Commande créée READY : le staff est invité à servir directement.
      expect(text).toContain('Commande prête : merci de la servir sans délai.');
      expect(text).not.toContain('démarrer la préparation');
    });

    it('paid absent (défaut) : garde le libellé payé historique', () => {
      const text = restaurantOrderConfirmedWhatsappTemplate(BASE);

      expect(text).toContain('*Nouvelle commande payée*');
      expect(text).not.toContain('*Nouvelle commande sur place*');
      expect(text).toContain(`Total: *${Number(2500).toLocaleString('fr-FR')} XAF*`);
    });

    it('paid=false sans table/siège : aucune ligne Table/Siège rendue', () => {
      const text = restaurantOrderConfirmedWhatsappTemplate({ ...BASE, paid: false });

      expect(text).toContain('*Nouvelle commande sur place*');
      expect(text).not.toContain('Table:');
      expect(text).not.toContain('Siège:');
    });
  });

  describe('Email', () => {
    it('paid=false : sujet « sur place », intro, détail Total/Table/Siège présents', () => {
      const mail = restaurantOrderConfirmedTemplate({
        ...BASE,
        paid: false,
        tableLabel: 'Table 3',
        seatLabel: 'Siège 1',
      });

      expect(mail.subject).toBe('Nouvelle commande sur place - ORD-1');
      expect(mail.html).toContain('Nouvelle commande sur place');
      expect(mail.html).toContain('validée sans paiement');
      expect(mail.html).toContain('Elle est déjà prête');
      expect(mail.html).toContain('Commande prête : merci de la servir sans délai.');
      expect(mail.html).toContain('Table 3');
      expect(mail.html).toContain('Siège 1');
      expect(mail.html).toContain('2500 XAF');
    });

    it('paid absent (défaut) : sujet et intro payés conservés', () => {
      const mail = restaurantOrderConfirmedTemplate(BASE);

      expect(mail.subject).toBe('Nouvelle commande payée - ORD-1');
      expect(mail.html).toContain('Nouvelle commande payée');
      expect(mail.html).toContain('Un paiement client vient d’être confirmé');
      expect(mail.html).toContain('2500 XAF');
    });
  });
});
