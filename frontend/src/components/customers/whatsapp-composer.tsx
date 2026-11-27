'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2, MessageCircle, Phone } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input, Label, Textarea } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/api';
import { db } from '@/lib/db';
import { formatTZS } from '@/lib/format';
import { isValidTanzanianPhone, normalizeWhatsAppPhone } from '@/lib/phone';
import {
  WHATSAPP_TEMPLATES,
  buildWhatsAppUrl,
  renderWhatsAppTemplate,
  type WhatsAppTemplateId
} from '@/lib/whatsapp';
import type { Customer } from '@/lib/types';

export function WhatsAppComposer({
  customer,
  businessName,
  outstanding,
  canEditPhone,
  onClose,
  onPhoneSaved
}: {
  customer: Customer;
  businessName: string;
  outstanding: number;
  canEditPhone: boolean;
  onClose: () => void;
  onPhoneSaved: (phone: string | null) => void;
}) {
  const [template, setTemplate] = useState<WhatsAppTemplateId>('debt_reminder');
  const [message, setMessage] = useState('');
  const [phone, setPhone] = useState(customer.phone ?? '');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [savingPhone, setSavingPhone] = useState(false);

  const currentPhone = customer.phone ?? '';
  const normalizedPhone = normalizeWhatsAppPhone(currentPhone);
  const phoneValid = Boolean(normalizedPhone);

  useEffect(() => {
    setMessage(
      renderWhatsAppTemplate('debt_reminder', {
        customerName: customer.name,
        businessName,
        outstanding
      })
    );
  }, [customer.name, businessName, outstanding]);

  const handleTemplate = (id: WhatsAppTemplateId) => {
    setTemplate(id);
    if (id !== 'custom') {
      setMessage(
        renderWhatsAppTemplate(id, {
          customerName: customer.name,
          businessName,
          outstanding
        })
      );
    }
  };

  const previewUrl = useMemo(
    () => buildWhatsAppUrl(currentPhone, message),
    [currentPhone, message]
  );

  const savePhone = async () => {
    const value = phone.trim();
    if (!value || !isValidTanzanianPhone(value)) {
      setPhoneError('Use 07xx xxx xxx or +2557xx xxx xxx');
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setPhoneError('Saving the WhatsApp number needs internet');
      return;
    }
    setSavingPhone(true);
    setPhoneError(null);
    try {
      const res = await apiRequest<{ customer: Customer }>(`/customers/${customer.id}`, {
        method: 'PATCH',
        body: { phone: value }
      });
      await db.customers.put(res.customer);
      onPhoneSaved(res.customer.phone ?? null);
      toast.success('WhatsApp number saved', res.customer.phone ?? value);
    } catch (err) {
      setPhoneError(err instanceof Error ? err.message : 'Could not save the number');
    } finally {
      setSavingPhone(false);
    }
  };

  const openChat = () => {
    if (!phoneValid || !previewUrl) {
      toast.error('Add a valid WhatsApp number first');
      return;
    }
    if (!message.trim()) {
      toast.error('Write a message before opening WhatsApp');
      return;
    }
    window.open(previewUrl, '_blank', 'noopener,noreferrer');
    toast.info('WhatsApp opened', 'Send the message in WhatsApp. The ERP does not track delivery.');
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`WhatsApp · ${customer.name}`}
      description="Click-to-chat opens WhatsApp with your message. Nothing is sent automatically."
      size="lg"
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-line p-3">
          <div className="flex items-start gap-2">
            <Phone size={15} className="mt-0.5 text-muted" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-ink">WhatsApp number</p>
              {phoneValid ? (
                <p className="mt-0.5 text-sm font-medium text-ink">+{normalizedPhone}</p>
              ) : (
                <p className="mt-0.5 text-xs text-berry">
                  {currentPhone ? 'This number is not a valid Tanzanian WhatsApp number.' : 'No phone number saved.'}
                </p>
              )}
            </div>
          </div>
          {!phoneValid && canEditPhone && (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <Input
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                placeholder="+2557xx xxx xxx"
                type="tel"
                inputMode="tel"
              />
              <Button type="button" variant="outline" onClick={() => void savePhone()} disabled={savingPhone}>
                {savingPhone ? <Loader2 className="h-4 w-4 animate-spin" /> : <Phone size={14} />}
                Save number
              </Button>
            </div>
          )}
          {!phoneValid && !canEditPhone && (
            <p className="mt-2 text-[11px] text-muted">
              Ask the owner to add a valid phone number before using WhatsApp.
            </p>
          )}
          {phoneError && <p className="mt-2 text-xs text-berry">{phoneError}</p>}
        </div>

        <div>
          <Label>Message type</Label>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {WHATSAPP_TEMPLATES.map((entry) => (
              <Button
                key={entry.id}
                type="button"
                size="sm"
                variant={template === entry.id ? 'primary' : 'outline'}
                onClick={() => handleTemplate(entry.id)}
                title={entry.hint}
              >
                {entry.label}
              </Button>
            ))}
          </div>
        </div>

        <div>
          <Label htmlFor="wa-message">Message</Label>
          <Textarea
            id="wa-message"
            rows={5}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="Write the message to send…"
          />
          <p className="mt-1 text-[10px] text-muted">
            Personalised with the customer name and current balance ({formatTZS(outstanding)}).
          </p>
        </div>

        <div>
          <Label>Preview</Label>
          <div className="mt-1.5 whitespace-pre-wrap rounded-xl border border-line bg-cream/60 p-3 text-sm text-ink">
            {message || 'Your message will appear here.'}
          </div>
        </div>

        <div className="rounded-xl border border-[#f2dfb5] bg-[#fdf3dd] px-3 py-2 text-[11px] leading-relaxed text-[#8b681f]">
          Only message customers who expect to hear from you. Promotional messages need the customer&apos;s
          consent and must follow WhatsApp policy.
        </div>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={openChat} disabled={!phoneValid || !message.trim()}>
            <MessageCircle size={15} /> Open WhatsApp
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
