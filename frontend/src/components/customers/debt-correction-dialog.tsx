'use client';

import { useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/api';
import { db } from '@/lib/db';
import { formatTZS } from '@/lib/format';
import type { DebtEntry, Payment, Tender } from '@/lib/types';

const TENDER_OPTIONS: Array<{ value: Tender; label: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'mpesa', label: 'M-Pesa' },
  { value: 'tigopesa', label: 'Tigo Pesa' },
  { value: 'airtel', label: 'Airtel Money' },
  { value: 'bank', label: 'Bank' }
];

export function DebtCorrectionDialog({
  customerId,
  entry,
  onClose,
  onSaved
}: {
  customerId: string;
  entry: DebtEntry;
  onClose: () => void;
  onSaved: (payment: Payment, outstanding: number) => void;
}) {
  const [action, setAction] = useState<'change_tender' | 'void'>('change_tender');
  const [tender, setTender] = useState<Tender>('cash');
  const [reference, setReference] = useState(entry.reference ?? '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('Debt corrections need internet so the audit history is saved.');
      return;
    }
    if (reason.trim().length < 3) {
      setError('Enter a reason for this correction.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiRequest<{
        payment: Payment;
        outstanding: number;
      }>(`/customers/${customerId}/debts/${entry.id}/correct`, {
        method: 'POST',
        body: {
          action,
          ...(action === 'change_tender'
            ? { tender, reference: reference.trim() || null }
            : {}),
          reason: reason.trim()
        }
      });

      const existing = await db.payments.get(entry.id);
      if (existing) {
        await db.payments.put({
          ...existing,
          tender: res.payment.tender ?? existing.tender,
          reference: res.payment.reference ?? existing.reference,
          isReversed: Boolean(res.payment.isReversed),
          updatedAt: res.payment.updatedAt ?? new Date().toISOString()
        });
      }

      toast.success(
        action === 'void' ? 'Debt cancelled' : 'Debt corrected',
        'The customer balance has been recalculated.'
      );
      onSaved(res.payment, res.outstanding);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not correct this debt');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Correct debt · ${entry.receiptNo}`}
      description={`Credit amount ${formatTZS(entry.amount)} recorded on ${new Date(entry.soldAt).toLocaleDateString('en-GB')}.`}
      size="md"
    >
      <div className="space-y-4">
        <div>
          <Label>What is wrong?</Label>
          <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setAction('change_tender')}
              className={`rounded-xl border p-3 text-left transition ${
                action === 'change_tender'
                  ? 'border-brand-300 bg-brand-50'
                  : 'border-line bg-white hover:border-brand-200'
              }`}
            >
              <p className="text-xs font-semibold text-ink">Wrong payment method</p>
              <p className="mt-0.5 text-[10px] text-muted">
                The customer paid by cash or mobile money, not credit. Revenue stays the same.
              </p>
            </button>
            <button
              type="button"
              onClick={() => setAction('void')}
              className={`rounded-xl border p-3 text-left transition ${
                action === 'void'
                  ? 'border-[#f0cdd5] bg-[#fbecef]'
                  : 'border-line bg-white hover:border-[#f0cdd5]'
              }`}
            >
              <p className="text-xs font-semibold text-berry">Cancel this debt</p>
              <p className="mt-0.5 text-[10px] text-muted">
                Reverse the credit entry. The payment history stays, but the debt is written off.
              </p>
            </button>
          </div>
        </div>

        {action === 'change_tender' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="debt-tender">Correct payment method</Label>
              <Select
                id="debt-tender"
                value={tender}
                onChange={(event) => setTender(event.target.value as Tender)}
              >
                {TENDER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="debt-reference">Reference (optional)</Label>
              <Input
                id="debt-reference"
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                placeholder="M-Pesa code, etc."
              />
            </div>
          </div>
        ) : (
          <div className="flex gap-2 rounded-xl border border-[#f0cdd5] bg-[#fbecef] p-3 text-xs text-berry">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <p>
              This cancels the credit record. The original receipt and payment row remain in history,
              and the customer balance is reduced. This cannot be undone.
            </p>
          </div>
        )}

        <div>
          <Label htmlFor="debt-reason">Reason</Label>
          <Textarea
            id="debt-reason"
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="e.g. customer paid cash, duplicate credit entry, wrong customer"
          />
        </div>

        {error && (
          <p className="rounded-xl border border-[#f0cdd5] bg-[#fbecef] px-3 py-2 text-xs font-medium text-berry">
            {error}
          </p>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant={action === 'void' ? 'danger' : 'primary'}
            onClick={() => void submit()}
            disabled={saving}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {action === 'void' ? 'Cancel this debt' : 'Save correction'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
