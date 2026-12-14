import { MailTemplate, renderMailLayout } from '../mail-layout';

export type RestaurantOrderConfirmedItem = {
  name: string;
  quantity: number;
  subtotal: number;
};

export function restaurantOrderConfirmedTemplate(input: {
  orderNumber: string;
  restaurantName?: string;
  clientName?: string;
  clientPhone?: string;
  address?: string;
  total?: number;
  items?: RestaurantOrderConfirmedItem[];
  paid?: boolean;
  tableLabel?: string;
  seatLabel?: string;
  orderUrl?: string;
}): MailTemplate {
  const items = (input.items || [])
    .map((item) => `${item.quantity} x ${item.name} (${item.subtotal} XAF)`)
    .join('\n');
  const paid = input.paid !== false;

  return {
    subject: `${paid ? 'Nouvelle commande payée' : 'Nouvelle commande sur place'} - ${input.orderNumber}`,
    html: renderMailLayout({
      preview: `La commande ${input.orderNumber} vient d'être confirmée.`,
      eyebrow: 'Restaurant',
      title: paid ? 'Nouvelle commande payée' : 'Nouvelle commande sur place',
      intro: paid
        ? 'Un paiement client vient d’être confirmé. La commande peut maintenant être traitée par le restaurant.'
        : 'Une commande sur place vient d’être validée sans paiement. Elle est déjà prête : le service peut commencer immédiatement.',
      body: items ? `Articles:\n${items}` : undefined,
      details: [
        { label: 'Numéro de commande', value: input.orderNumber },
        { label: 'Restaurant', value: input.restaurantName },
        { label: 'Client', value: input.clientName },
        { label: 'Téléphone client', value: input.clientPhone },
        { label: 'Adresse', value: input.address },
        { label: 'Table', value: input.tableLabel },
        { label: 'Siège', value: input.seatLabel },
        { label: 'Total', value: input.total !== undefined ? `${input.total} XAF` : undefined },
      ],
      cta: input.orderUrl ? { label: 'Voir la commande', url: input.orderUrl } : undefined,
      note: paid
        ? 'Merci de confirmer rapidement la commande et de démarrer la préparation.'
        : 'Commande prête : merci de la servir sans délai.',
    }),
  };
}
