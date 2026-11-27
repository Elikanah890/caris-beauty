import { formatTZS } from './format';
import { normalizeWhatsAppPhone } from './phone';

export type WhatsAppTemplateId =
  | 'debt_reminder'
  | 'payment_confirmation'
  | 'new_products'
  | 'promotion'
  | 'custom';

export interface WhatsAppTemplate {
  id: WhatsAppTemplateId;
  label: string;
  hint: string;
}

export interface WhatsAppContext {
  customerName: string;
  businessName: string;
  outstanding: number;
  customMessage?: string;
}

export const WHATSAPP_TEMPLATES: WhatsAppTemplate[] = [
  {
    id: 'debt_reminder',
    label: 'Outstanding debt reminder',
    hint: 'Friendly reminder with the current balance'
  },
  {
    id: 'payment_confirmation',
    label: 'Payment confirmation',
    hint: 'Thank the customer and show the updated balance'
  },
  {
    id: 'new_products',
    label: 'New product announcement',
    hint: 'Tell the customer about new arrivals'
  },
  {
    id: 'promotion',
    label: 'Promotional offer',
    hint: 'Invite the customer to a current offer'
  },
  { id: 'custom', label: 'Custom message', hint: 'Write your own message' }
];

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

export function renderWhatsAppTemplate(
  template: WhatsAppTemplateId,
  context: WhatsAppContext
): string {
  const name = firstName(context.customerName);
  const business = context.businessName || 'our shop';
  const owed = formatTZS(context.outstanding);

  switch (template) {
    case 'debt_reminder':
      return `Habari ${name}, this is a friendly reminder that your outstanding balance at ${business} is ${owed}. Please let us know when you can settle it. Asante!`;
    case 'payment_confirmation':
      return `Habari ${name}, thank you for your payment at ${business}. Your updated balance is ${owed}. Asante!`;
    case 'new_products':
      return `Habari ${name}, we have new products at ${business}. Reply to this message or visit us to see what is available. Asante!`;
    case 'promotion':
      return `Habari ${name}, ${business} has a special offer today. Reply to this message to learn more. Asante!`;
    case 'custom':
    default:
      return context.customMessage ?? '';
  }
}

export function buildWhatsAppUrl(phone: string | null | undefined, message: string): string | null {
  const normalized = normalizeWhatsAppPhone(phone);
  if (!normalized) return null;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
}

export function openWhatsApp(phone: string | null | undefined, message: string): boolean {
  const url = buildWhatsAppUrl(phone, message);
  if (!url) return false;
  window.open(url, '_blank', 'noopener,noreferrer');
  return true;
}
