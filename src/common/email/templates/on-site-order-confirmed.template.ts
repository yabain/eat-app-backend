import { MailTemplate, renderMailLayout } from '../mail-layout';

export type OnSiteOrderConfirmedItem = {
  name: string;
  quantity: number;
  subtotal: number;
};

/**
 * Confirmation CLIENT d'une commande sur place (validée sans paiement).
 * Contient le détail (articles, quantités, prix, total, table, siège) et
 * l'engagement de service « d'ici peu ».
 */
export function onSiteOrderConfirmedTemplate(input: {
  orderNumber: string;
  restaurantName?: string;
  tableLabel?: string;
  seatLabel?: string;
  total?: number;
  items?: OnSiteOrderConfirmedItem[];
  orderUrl?: string;
}): MailTemplate {
  const items = (input.items || [])
    .map((item) => `${item.quantity} x ${item.name} (${item.subtotal} XAF)`)
    .join('\n');

  return {
    subject: `Commande sur place confirmée - ${input.orderNumber}`,
    html: renderMailLayout({
      preview: `Votre commande ${input.orderNumber} est bien enregistrée.`,
      eyebrow: 'Commande sur place',
      title: 'Commande confirmée',
      intro: `Votre commande${input.restaurantName ? ` chez ${input.restaurantName}` : ''} a bien été enregistrée et est déjà prête. Vous serez servi d’ici peu.`,
      body: items ? `Articles:\n${items}` : undefined,
      details: [
        { label: 'Numéro de commande', value: input.orderNumber },
        { label: 'Restaurant', value: input.restaurantName },
        { label: 'Table', value: input.tableLabel },
        { label: 'Siège', value: input.seatLabel },
        { label: 'Total', value: input.total !== undefined ? `${input.total} XAF` : undefined },
      ],
      cta: input.orderUrl ? { label: 'Suivre ma commande', url: input.orderUrl } : undefined,
      note: 'Merci de votre confiance. Bon appétit !',
    }),
  };
}
