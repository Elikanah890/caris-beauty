'use client';

import { useEffect, useState } from 'react';
import { Loader2, MessageCircle, PencilLine, Phone, Wallet } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { WhatsAppComposer } from './whatsapp-composer';
import { DebtCorrectionDialog } from './debt-correction-dialog';
import { apiRequest } from '@/lib/api';
import { formatDateTime, formatTZS } from '@/lib/format';
import type { Customer, DebtEntry, DebtsResponse, Payment, Tender } from '@/lib/types';

const TENDER_LABELS: Record<Tender, string> = {
  cash: 'Cash',
  mpesa: 'M-Pesa',
  tigopesa: 'Tigo Pesa',
  airtel: 'Airtel Money',
  bank: 'Bank',
  credit: 'Credit'
};

export function CustomerProfileDialog({
  customer,
  businessName,
  outstanding,
  canEditCustomer,
  canManageDebts,
  onClose,
  onCustomerUpdated
}: {
  customer: Customer;
  businessName: string;
  outstanding: number;
  canEditCustomer: boolean;
  canManageDebts: boolean;
  onClose: () => void;
  onCustomerUpdated: (customer: Customer) => void;
}) {
  const [debts, setDebts] = useState<DebtsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [whatsappOpen, setWhatsappOpen] = useState(false);
  const [correctionEntry, setCorrectionEntry] = useState<DebtEntry | null>(null);

  const reloadDebts = async () => {
    setLoading(true);
    setError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setLoading(false);
      setError('Debt details need internet. You can still use WhatsApp with the saved phone number.');
      return;
    }
    try {
      const result = await apiRequest<DebtsResponse>(`/customers/${customer.id}/debts`);
      setDebts(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load debt details');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reloadDebts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer.id]);

  const currentOutstanding = debts?.outstanding ?? outstanding;
  const entries = debts?.entries ?? [];
  const corrections = debts?.corrections ?? [];

  const onCorrectionSaved = (payment: Payment, newOutstanding: number) => {
    setDebts((current) =>
      current
        ? {
            ...current,
            outstanding: newOutstanding,
            entries: current.entries.map((entry) =>
              entry.id === payment.id
                ? {
                    ...entry,
                    tender: payment.tender,
                    reference: payment.reference ?? entry.reference,
                    isReversed: payment.isReversed,
                    updatedAt: payment.updatedAt
                  }
                : entry
            )
          }
        : current
    );
    void reloadDebts();
  };

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => !open && onClose()}
        title={customer.name}
        description={`Customer profile · ${customer.phone ?? 'No phone number'}`}
        size="lg"
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl bg-cream/60 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Outstanding</p>
              <p className="numeric mt-0.5 font-display text-lg font-semibold text-ink">
                {formatTZS(currentOutstanding)}
              </p>
            </div>
            <div className="rounded-xl bg-cream/60 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Credit limit</p>
              <p className="numeric mt-0.5 text-sm font-semibold text-ink">
                {customer.creditLimit ? formatTZS(customer.creditLimit) : 'None'}
              </p>
            </div>
            <div className="rounded-xl bg-cream/60 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Phone</p>
              <p className="mt-0.5 text-sm font-semibold text-ink">{customer.phone ?? 'Not saved'}</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button variant="success" onClick={() => setWhatsappOpen(true)}>
              <MessageCircle size={15} /> WhatsApp
            </Button>
            <Button variant="outline" onClick={() => void reloadDebts()} disabled={loading}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wallet size={15} />}
              Refresh debts
            </Button>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-semibold text-ink">Credit records</p>
              <Badge variant="warning">{entries.filter((entry) => entry.tender === 'credit' && !entry.isReversed).length} open</Badge>
            </div>
            {loading ? (
              <div className="space-y-2">
                {[0, 1].map((index) => (
                  <div key={index} className="h-16 animate-pulse rounded-xl bg-cream" />
                ))}
              </div>
            ) : error ? (
              <p className="rounded-xl bg-cream px-3 py-2 text-[11px] text-muted">{error}</p>
            ) : entries.length === 0 ? (
              <p className="rounded-xl border border-line px-3 py-3 text-xs text-muted">
                No credit records for this customer.
              </p>
            ) : (
              <div className="space-y-2">
                {entries.map((entry) => {
                  const open = entry.tender === 'credit' && !entry.isReversed;
                  return (
                    <div key={entry.id} className="rounded-xl border border-line px-3 py-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold text-ink">{entry.receiptNo}</p>
                          <p className="mt-0.5 text-[10px] text-muted">
                            {formatDateTime(entry.soldAt)} · {TENDER_LABELS[entry.tender] ?? entry.tender}
                            {entry.reference ? ` · ${entry.reference}` : ''}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="numeric text-xs font-bold text-ink">{formatTZS(entry.amount)}</p>
                          {entry.tender !== 'credit' ? (
                            <Badge variant="info">Corrected</Badge>
                          ) : entry.isReversed ? (
                            <Badge variant="danger">Cancelled</Badge>
                          ) : (
                            <Badge variant="warning">Credit</Badge>
                          )}
                        </div>
                      </div>
                      {open && canManageDebts && (
                        <div className="mt-2 flex justify-end">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-berry"
                            onClick={() => setCorrectionEntry(entry)}
                          >
                            <PencilLine size={13} /> Correct debt
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {corrections.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold text-ink">Correction history</p>
              <div className="space-y-1.5">
                {corrections.slice(0, 6).map((correction) => (
                  <div key={correction.id} className="rounded-xl bg-cream/60 px-3 py-2 text-[10px] text-muted">
                    <span className="font-semibold text-ink">
                      {correction.action === 'void' ? 'Debt cancelled' : 'Payment method corrected'}
                    </span>{' '}
                    · {formatTZS(correction.amount)} · {correction.oldTender}
                    {correction.newTender ? ` → ${correction.newTender}` : ''} ·{' '}
                    {correction.userName ?? 'System'} · {formatDateTime(correction.createdAt)}
                    <p className="mt-0.5">{correction.reason}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-line pt-3">
            <p className="flex items-center gap-1.5 text-[10px] text-muted">
              <Phone size={11} /> {customer.email ?? customer.notes ?? 'Customer contact'}
            </p>
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </Dialog>

      {whatsappOpen && (
        <WhatsAppComposer
          customer={customer}
          businessName={businessName}
          outstanding={currentOutstanding}
          canEditPhone={canEditCustomer}
          onClose={() => setWhatsappOpen(false)}
          onPhoneSaved={(phone) => onCustomerUpdated({ ...customer, phone })}
        />
      )}

      {correctionEntry && (
        <DebtCorrectionDialog
          customerId={customer.id}
          entry={correctionEntry}
          onClose={() => setCorrectionEntry(null)}
          onSaved={onCorrectionSaved}
        />
      )}
    </>
  );
}
