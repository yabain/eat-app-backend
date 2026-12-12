import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import {
  accountCreatedTemplate,
  deliveryAssignedTemplate,
  menuItemAvailableTemplate,
  onSiteOrderConfirmedTemplate,
  orderConfirmedTemplate,
  orderDeliveredTemplate,
  orderStatusChangedTemplate,
  passwordChangedTemplate,
  restaurantOrderConfirmedTemplate,
  resetPasswordTemplate,
  withdrawalFailedUserTemplate,
  withdrawalFailedAdminTemplate,
  withdrawalReconciliationAdminTemplate,
} from '../../common/email/templates';
import { MailTemplate } from '../../common/email/mail-layout';
import {
  accountCreatedWhatsappTemplate,
  deliveryAssignedWhatsappTemplate,
  deliveryStartedWhatsappTemplate,
  deliveryStartReminderWhatsappTemplate,
  menuItemAvailableWhatsappTemplate,
  onSiteOrderConfirmedWhatsappTemplate,
  orderConfirmedWhatsappTemplate,
  orderDeliveredWhatsappTemplate,
  orderStatusChangedWhatsappTemplate,
  passwordChangedWhatsappTemplate,
  restaurantPreparationReminderWhatsappTemplate,
  restaurantOrderConfirmedWhatsappTemplate,
  resetPasswordWhatsappTemplate,
  withdrawalFailedUserWhatsappTemplate,
  withdrawalFailedAdminWhatsappTemplate,
  withdrawalReconciliationAdminWhatsappTemplate,
} from '../../common/whatsapp/templates';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { NotificationChannel, NotificationDeliveryStatus } from '../../database/schemas/notification-delivery.schema';
import { NotificationDeliveryLogService } from './notification-delivery-log.service';
import {
  SMTP_NOT_CONFIGURED_MESSAGE,
  maskPersonalData,
  maskRecipient,
  resolveRetryDelayMinutes,
  sanitizeErrorMessage,
} from './notification-delivery.util';

/**
 * Libellés dont le contenu contient un lien à usage unique (réinitialisation
 * de mot de passe). Le contenu n'est jamais conservé en base et ces messages
 * ne sont pas relancés : un lien relancé plus tard serait périmé ou sensible.
 */
const UNSTORED_CONTENT_LABELS = new Set<string>(['reset_password']);

type DeliveryAttempt = {
  label: string;
  channel: NotificationChannel;
  recipient: string;
  subject?: string;
  content: string;
  send: () => Promise<void>;
};

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly whatsappService: WhatsappService,
    private readonly deliveryLog: NotificationDeliveryLogService,
  ) {}

  sendAccountCreated(email: string | undefined, phone: string | undefined, input: { firstName?: string; loginUrl?: string }) {
    const template = accountCreatedTemplate(input);
    const whatsappText = accountCreatedWhatsappTemplate(input);
    this.dispatch('account_created', () => Promise.all([
      this.notifyEmail('account_created', email, template),
      this.notifyWhatsapp('account_created', phone, whatsappText),
    ]));
  }

  sendResetPassword(email: string | undefined, phone: string | undefined, input: { resetLink: string; expiresIn?: string; firstName?: string; }) {
    const template = resetPasswordTemplate(input);
    const whatsappText = resetPasswordWhatsappTemplate(input);
    this.dispatch('reset_password', () => Promise.all([
      this.notifyEmail('reset_password', email, template),
      this.notifyWhatsapp('reset_password', phone, whatsappText),
    ]));
  }

  sendPasswordChanged(email: string | undefined, phone: string | undefined, input: { firstName?: string; loginUrl?: string }) {
    const template = passwordChangedTemplate(input);
    const whatsappText = passwordChangedWhatsappTemplate(input);
    this.dispatch('password_changed', () => Promise.all([
      this.notifyEmail('password_changed', email, template),
      this.notifyWhatsapp('password_changed', phone, whatsappText),
    ]));
  }

  async sendOrderConfirmed(email: string, phone: string, orderNumber: string) {
    const input = {
      orderNumber,
      orderUrl: this.buildOrderUrl(orderNumber),
    };
    this.dispatch(`order_confirmed:${orderNumber}`, () => Promise.all([
      this.notifyEmail('order_confirmed', email, orderConfirmedTemplate(input)),
      this.notifyWhatsapp('order_confirmed', phone, orderConfirmedWhatsappTemplate(input)),
    ]));
    this.logger.log(`Notify confirmed order ${orderNumber} to ${maskRecipient(email)} / ${maskRecipient(phone)}`);
  }

  async sendRestaurantOrderConfirmed(recipients: Array<string | { email?: string; phone?: string }>, order: any) {
    const contacts = this.normalizeContacts(recipients);
    if (!contacts.length) return;

    const input = {
      orderNumber: order.orderNumber,
      restaurantName: order.restaurantName,
      clientName: order.clientName,
      clientPhone: order.clientPhone,
      address: order.address,
      total: order.total,
      items: order.items,
      // Paiement requis absent (commandes payées historiques) → libellés payés.
      paid: order.paid !== false,
      tableLabel: order.tableLabel,
      seatLabel: order.seatLabel,
      orderUrl: this.buildOpsOrderUrl(order.orderId),
    };
    const template = restaurantOrderConfirmedTemplate(input);
    const whatsappText = restaurantOrderConfirmedWhatsappTemplate(input);

    this.dispatch(`restaurant_order_confirmed:${order.orderNumber}`, () => Promise.all(
      contacts.flatMap((contact) => [
        this.notifyEmail('restaurant_order_confirmed', contact.email, template),
        this.notifyWhatsapp('restaurant_order_confirmed', contact.phone, whatsappText),
      ]),
    ));
    this.logger.log(`Notify restaurant staff order ${order.orderNumber} to ${contacts.map((c) => maskRecipient(c.email || c.phone)).join(', ')}`);
  }

  /**
   * Confirmation CLIENT d'une commande sur place validée sans paiement
   * (yChat « Commander ») : détail de la commande + table/siège + total +
   * engagement de service « d'ici peu ». Email et WhatsApp si disponibles.
   */
  sendOnSiteOrderConfirmed(
    email: string | undefined,
    phone: string | undefined,
    order: {
      orderNumber: string;
      restaurantName?: string;
      tableLabel?: string;
      seatLabel?: string;
      total?: number;
      items?: Array<{ name: string; quantity: number; subtotal: number }>;
    },
  ) {
    const input = {
      ...order,
      orderUrl: this.buildOrderUrl(order.orderNumber),
    };
    this.dispatch(`on_site_order_confirmed:${order.orderNumber}`, () => Promise.all([
      this.notifyEmail('on_site_order_confirmed', email, onSiteOrderConfirmedTemplate(input)),
      this.notifyWhatsapp('on_site_order_confirmed', phone, onSiteOrderConfirmedWhatsappTemplate(input)),
    ]));
    this.logger.log(`Notify on-site order ${order.orderNumber} to client ${maskRecipient(email || phone)}`);
  }

  async sendDeliveryAssigned(email: string | undefined, phone: string | undefined, order: any) {
    const input = {
      orderNumber: order.orderNumber,
      driverName: order.driverName,
      restaurantName: order.restaurantName,
      clientName: order.clientName,
      clientPhone: order.clientPhone,
      address: order.address,
      total: order.total,
      orderUrl: this.buildDriverUrl(),
    };
    this.dispatch(`delivery_assigned:${order.orderNumber}`, () => Promise.all([
      this.notifyEmail('delivery_assigned', email, deliveryAssignedTemplate(input)),
      this.notifyWhatsapp('delivery_assigned', phone, deliveryAssignedWhatsappTemplate(input)),
    ]));
    this.logger.log(`Notify delivery assignment ${order.orderNumber} to ${maskRecipient(email || phone)}`);
  }

  sendRestaurantPreparationReminder(
    recipients: Array<{ phone?: string }>,
    order: { orderId: string; orderNumber: string; restaurantName?: string; elapsedMinutes?: number },
  ) {
    const contacts = this.normalizeContacts(recipients);
    if (!contacts.length) return;
    const message = restaurantPreparationReminderWhatsappTemplate({
      ...order,
      orderUrl: this.buildOpsOrderUrl(order.orderId),
    });
    this.dispatch(`restaurant_preparation_reminder:${order.orderNumber}`, () => Promise.all(
      contacts.map((contact) => this.notifyWhatsapp('restaurant_preparation_reminder', contact.phone, message)),
    ));
  }

  sendDeliveryStartReminder(
    phone: string | undefined,
    input: {
      orderNumber: string;
      driverName?: string;
      restaurantName?: string;
      address?: string;
      elapsedMinutes?: number;
    },
  ) {
    this.dispatch(`delivery_start_reminder:${input.orderNumber}`, () => this.notifyWhatsapp(
      'delivery_start_reminder',
      phone,
      deliveryStartReminderWhatsappTemplate({
        ...input,
        orderUrl: this.buildDriverUrl(),
      }),
    ));
  }

  sendDeliveryStartedWhatsapp(phone: string | undefined, orderNumber: string) {
    this.dispatch(`delivery_started:${orderNumber}`, () => this.notifyWhatsapp(
      'delivery_started',
      phone,
      deliveryStartedWhatsappTemplate({
        orderNumber,
        orderUrl: this.buildOrderUrl(orderNumber),
      }),
    ));
  }

  async sendStatusChanged(email: string, phone: string, orderNumber: string, status: string) {
    const input = {
      orderNumber,
      status,
      orderUrl: this.buildOrderUrl(orderNumber),
    };
    this.dispatch(`order_status_changed:${orderNumber}`, () => Promise.all([
      this.notifyEmail('order_status_changed', email, orderStatusChangedTemplate(input)),
      this.notifyWhatsapp('order_status_changed', phone, orderStatusChangedWhatsappTemplate(input)),
    ]));
    this.logger.log(`Notify order ${orderNumber} status ${status} to ${maskRecipient(email)} / ${maskRecipient(phone)}`);
  }

  async sendDelivered(email: string, phone: string, orderNumber: string) {
    const input = {
      orderNumber,
      orderUrl: this.buildOrderUrl(orderNumber),
    };
    this.dispatch(`order_delivered:${orderNumber}`, () => Promise.all([
      this.notifyEmail('order_delivered', email, orderDeliveredTemplate(input)),
      this.notifyWhatsapp('order_delivered', phone, orderDeliveredWhatsappTemplate(input)),
    ]));
    this.logger.log(`Notify delivered order ${orderNumber} to ${maskRecipient(email)} / ${maskRecipient(phone)}`);
  }

  async sendWithdrawalFailed(
    recipient: { email?: string; phone?: string; firstName?: string } | undefined | null,
    input: { amount: number; currency?: string; phone?: string; withdrawalId?: string },
  ) {
    if (!recipient) return;
    const renderInput = {
      firstName: recipient.firstName,
      amount: input.amount,
      currency: input.currency,
      phone: input.phone,
      withdrawalId: input.withdrawalId,
    };
    const template = withdrawalFailedUserTemplate(renderInput);
    const whatsappText = withdrawalFailedUserWhatsappTemplate(renderInput);
    this.dispatch(`withdrawal_failed_user:${input.withdrawalId || input.phone || ''}`, () => Promise.all([
      this.notifyEmail('withdrawal_failed_user', recipient.email, template),
      this.notifyWhatsapp('withdrawal_failed_user', recipient.phone, whatsappText),
    ]));
  }

  async sendWithdrawalFailedAdmins(
    recipients: Array<{ email?: string; phone?: string }>,
    input: {
      amount: number;
      currency?: string;
      phone?: string;
      ownerType?: string;
      ownerLabel?: string;
      withdrawalId?: string;
      providerStatus?: string;
      errorDetail?: string;
    },
  ) {
    if (!recipients?.length) return;
    const contacts = this.normalizeContacts(recipients);
    if (!contacts.length) return;
    const template = withdrawalFailedAdminTemplate(input);
    const whatsappText = withdrawalFailedAdminWhatsappTemplate(input);
    this.dispatch(`withdrawal_failed_admin:${input.withdrawalId || ''}`, () => Promise.all(
      contacts.flatMap((contact) => [
        this.notifyEmail('withdrawal_failed_admin', contact.email, template),
        this.notifyWhatsapp('withdrawal_failed_admin', contact.phone, whatsappText),
      ]),
    ));
    this.logger.log(
      `Notify ${contacts.length} admin(s) — withdrawal ${input.withdrawalId} failed.`,
    );
  }

  /**
   * Alerte admin : un retrait nécessite une réconciliation manuelle (fonds
   * conservés, solde non recrédité). Fire-and-forget ; les appelants
   * garantissent le caractère « une seule fois » via l'état du retrait.
   */
  async sendWithdrawalReconciliationRequiredAdmins(
    recipients: Array<{ email?: string; phone?: string }>,
    input: {
      amount: number;
      currency?: string;
      phone?: string;
      ownerType?: string;
      ownerLabel?: string;
      withdrawalId?: string;
      providerStatus?: string;
      errorDetail?: string;
    },
  ) {
    if (!recipients?.length) return;
    const contacts = this.normalizeContacts(recipients);
    if (!contacts.length) return;
    const template = withdrawalReconciliationAdminTemplate(input);
    const whatsappText = withdrawalReconciliationAdminWhatsappTemplate(input);
    this.dispatch(
      `withdrawal_reconciliation_admin:${input.withdrawalId || ''}:${input.providerStatus || ''}`,
      () => Promise.all(
      contacts.flatMap((contact) => [
        this.notifyEmail('withdrawal_reconciliation_admin', contact.email, template),
        this.notifyWhatsapp('withdrawal_reconciliation_admin', contact.phone, whatsappText),
      ]),
    ));
    this.logger.warn(
      `Notify ${contacts.length} admin(s) — withdrawal ${input.withdrawalId} requires manual reconciliation.`,
    );
  }

  async sendMenuItemBackInStock(
    recipients: Array<{ email?: string; phone?: string; firstName?: string }>,
    input: { menuItemId: string; menuItemName: string; restaurantName?: string; restaurantId?: string },
  ) {
    if (!recipients?.length) return;
    const menuItemUrl = this.buildMenuItemUrl(input.menuItemId);
    for (const recipient of recipients) {
      const renderInput = {
        firstName: recipient.firstName,
        menuItemName: input.menuItemName,
        restaurantName: input.restaurantName,
        menuItemUrl,
      };
      const template = menuItemAvailableTemplate(renderInput);
      const whatsappText = menuItemAvailableWhatsappTemplate(renderInput);
      this.dispatch(`menu_item_available:${input.menuItemId}:${maskRecipient(recipient.email || recipient.phone)}`, () => Promise.all([
        this.notifyEmail('menu_item_available', recipient.email, template),
        this.notifyWhatsapp('menu_item_available', recipient.phone, whatsappText),
      ]));
    }
    this.logger.log(
      `Notify ${recipients.length} favorite watcher(s) — menu item ${input.menuItemName} back in stock.`,
    );
  }

  /**
   * Envoi direct d'un email HTML (annonces). Volontairement hors journal et
   * hors relance automatique : l'module annonces gère ses propres livraisons.
   */
  async sendRawHtml(
    email: string | undefined,
    subject: string,
    html: string,
    attachment?: { path: string; filename?: string; contentType?: string },
  ) {
    await this.sendTemplate(email, { subject, html }, true, attachment);
  }

  /**
   * Relance d'un email déjà journalisé (contenu stocké). Lève une erreur en cas d'échec.
   */
  async deliverEmail(email: string, template: MailTemplate): Promise<void> {
    const mailer = this.createTransporter();
    if (!mailer) throw new Error(SMTP_NOT_CONFIGURED_MESSAGE);
    await mailer.transporter.sendMail({
      from: mailer.from,
      to: email,
      subject: template.subject,
      html: template.html,
    });
  }

  /** Relance d'un WhatsApp déjà journalisé. Lève une erreur en cas d'échec. */
  async deliverWhatsapp(phone: string, message: string): Promise<void> {
    await this.whatsappService.sendText(phone, message);
  }

  /** Message d'erreur sûr (sans secrets ni données personnelles), pour la base et les logs. */
  describeFailure(error: unknown): string {
    return sanitizeErrorMessage(error, [this.configService.get<string>('SMTP_PASS')]);
  }

  private buildOrderUrl(orderNumber: string) {
    const frontendUrl = this.getFrontendUrl();
    if (!frontendUrl) return undefined;
    return `${frontendUrl}/orders/${encodeURIComponent(orderNumber)}`;
  }

  private buildOpsOrderUrl(orderId?: string) {
    const frontendUrl = this.getFrontendUrl();
    if (!frontendUrl || !orderId) return undefined;
    return `${frontendUrl}/manager/orders/${encodeURIComponent(orderId)}`;
  }

  private buildMenuItemUrl(menuItemId?: string) {
    const frontendUrl = this.getFrontendUrl();
    if (!frontendUrl || !menuItemId) return undefined;
    return `${frontendUrl}/menu-item/${encodeURIComponent(menuItemId)}`;
  }

  private buildDriverUrl() {
    const frontendUrl = this.getFrontendUrl();
    if (!frontendUrl) return undefined;
    return `${frontendUrl}/driver`;
  }

  private getFrontendUrl() {
    return this.normalizeUrl(this.configService.get<string>('FRONTEND_URL'));
  }

  buildPublicFrontendUrl() {
    return this.getFrontendUrl();
  }

  private createTransporter() {
    const smtpHost = this.configService.get<string>('SMTP_HOST');
    const smtpPort = Number(this.configService.get<string>('SMTP_PORT'));
    const smtpUser = this.configService.get<string>('SMTP_USER');
    const smtpPass = this.configService.get<string>('SMTP_PASS');

    if (!smtpHost || !smtpPort || !smtpUser || !smtpPass) return null;

    return {
      from: smtpUser,
      transporter: nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: smtpPort === 465,
        auth: { user: smtpUser, pass: smtpPass },
      }),
    };
  }

  /** Chemin historique (annonces via sendRawHtml) : non journalisé. */
  private async sendTemplate(
    email: string | undefined,
    template: MailTemplate,
    throwOnFailure = false,
    attachment?: { path: string; filename?: string; contentType?: string },
  ) {
    if (!email) return;
    const mailer = this.createTransporter();
    if (!mailer) {
      this.logger.warn(`SMTP is not configured; skipped email "${template.subject}" to ${maskRecipient(email)}`);
      if (throwOnFailure) throw new Error(SMTP_NOT_CONFIGURED_MESSAGE);
      return;
    }

    try {
      await mailer.transporter.sendMail({
        from: mailer.from,
        to: email,
        subject: template.subject,
        html: template.html,
        attachments: attachment
          ? [{
              path: attachment.path,
              filename: attachment.filename,
              contentType: attachment.contentType,
            }]
          : undefined,
      });
    } catch (error) {
      this.logger.warn(`Unable to send email "${template.subject}" to ${maskRecipient(email)}: ${this.describeFailure(error)}`);
      if (throwOnFailure) throw error;
    }
  }

  private async notifyEmail(label: string, email: string | undefined, template: MailTemplate) {
    if (!email) return;
    await this.deliverAndRecord({
      label,
      channel: NotificationChannel.EMAIL,
      recipient: email,
      subject: template.subject,
      content: template.html,
      send: () => this.deliverEmail(email, template),
    });
  }

  private async notifyWhatsapp(label: string, phone: string | undefined, message: string) {
    if (!phone) return;
    await this.deliverAndRecord({
      label,
      channel: NotificationChannel.WHATSAPP,
      recipient: phone,
      content: message,
      send: () => this.deliverWhatsapp(phone, message),
    });
  }

  /**
   * Exécute une tentative d'envoi puis la journalise (une ligne par canal et
   * par destinataire). Ne lève jamais d'exception : l'envoi n'est jamais
   * retardé ni interrompu par le journal.
   */
  private async deliverAndRecord(attempt: DeliveryAttempt): Promise<void> {
    const retriable = !UNSTORED_CONTENT_LABELS.has(attempt.label);
    const base = {
      channel: attempt.channel,
      label: attempt.label,
      recipient: attempt.recipient,
      subject: attempt.subject,
      content: retriable ? attempt.content : '',
      attempts: 1,
    };

    try {
      await attempt.send();
    } catch (error) {
      const lastError = this.describeFailure(error);
      this.logger.warn(
        `Notification "${attempt.label}" via ${attempt.channel} to ${maskRecipient(attempt.recipient)} failed: ${lastError}`,
      );
      await this.deliveryLog.record({
        ...base,
        status: retriable ? NotificationDeliveryStatus.RETRY_SCHEDULED : NotificationDeliveryStatus.FAILED,
        lastError,
        nextAttemptAt: retriable ? this.computeNextAttemptAt() : undefined,
      });
      return;
    }

    // Hors du try ci-dessus : un échec d'écriture ne doit jamais passer le message en RETRY_SCHEDULED (renvoi).
    await this.deliveryLog.recordDelivered({
      ...base,
      sentAt: new Date(),
    });
  }

  private computeNextAttemptAt(): Date {
    const delayMs = resolveRetryDelayMinutes(this.configService.get('NOTIFICATION_RETRY_DELAY_MINUTES')) * 60 * 1000;
    return new Date(Date.now() + delayMs);
  }

  private dispatch(label: string, task: () => Promise<unknown>) {
    void Promise.resolve()
      .then(task)
      .catch((error: unknown) => {
        this.logger.warn(`Notification "${maskPersonalData(label)}" failed: ${this.describeFailure(error)}`);
      });
  }

  private normalizeContacts(recipients: Array<string | { email?: string; phone?: string }> = []) {
    const map = new Map<string, { email?: string; phone?: string }>();
    for (const recipient of recipients) {
      const contact = typeof recipient === 'string'
        ? { email: recipient }
        : { email: recipient.email, phone: recipient.phone };
      const email = String(contact.email || '').trim().toLowerCase();
      const phone = String(contact.phone || '').replace(/\D/g, '');
      const key = email || phone;
      if (!key) continue;
      map.set(key, {
        email: email || undefined,
        phone: phone || undefined,
      });
    }
    return [...map.values()];
  }

  private normalizeUrl(url?: string) {
    const value = String(url || '').trim().replace(/\/+$/, '');
    if (!value) return undefined;
    return /^https?:\/\//i.test(value) ? value : `https://${value}`;
  }
}
