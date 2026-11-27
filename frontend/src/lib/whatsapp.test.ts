import { describe, expect, it } from 'vitest';
import {
  buildWhatsAppUrl,
  renderWhatsAppTemplate,
  type WhatsAppContext
} from './whatsapp';

const context: WhatsAppContext = {
  customerName: 'Amina Juma',
  businessName: 'Caris Beauty',
  outstanding: 3500
};

describe('WhatsApp click-to-chat', () => {
  it('normalizes Tanzanian numbers and URL-encodes the message', () => {
    const url = buildWhatsAppUrl('0712 345 678', 'Hello & welcome');
    expect(url).toBe('https://wa.me/255712345678?text=Hello%20%26%20welcome');
  });

  it('accepts international numbers', () => {
    expect(buildWhatsAppUrl('+255712345678', 'Hi')).toBe(
      'https://wa.me/255712345678?text=Hi'
    );
  });

  it('returns null for a missing or invalid number', () => {
    expect(buildWhatsAppUrl(null, 'Hi')).toBeNull();
    expect(buildWhatsAppUrl('123', 'Hi')).toBeNull();
  });

  it('personalizes the debt reminder', () => {
    const text = renderWhatsAppTemplate('debt_reminder', context);
    expect(text).toContain('Amina');
    expect(text).toContain('Caris Beauty');
    expect(text).toContain('TZS 3,500');
  });

  it('keeps a custom message unchanged', () => {
    expect(
      renderWhatsAppTemplate('custom', { ...context, customMessage: 'Custom hello' })
    ).toBe('Custom hello');
  });
});
