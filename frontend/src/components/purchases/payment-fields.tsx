'use client';

import { Input, Label, Select } from '@/components/ui/input';
import { formatTZS } from '@/lib/format';
import { PAYMENT_METHOD_LABEL } from '@/lib/purchases';
import type { Purchase } from '@/lib/types';

export interface PaymentDraft {
  /** A payment method, or "credit" when nothing has been paid yet. */
  method: string;
  /** Blank means the full total was paid. */
  amount: string;
}

export const FULLY_PAID_CASH: PaymentDraft = { method: 'cash', amount: '' };

/** What to save for a draft, or why it cannot be saved. */
export function resolvePayment(
  draft: PaymentDraft,
  total: number
): { paidVia: Purchase['paidVia']; amountPaid: number; error: string | null } {
  // "Nothing paid" is stored as a recorded payment of 0, which keeps it apart
  // from older purchases where payment was never recorded at all.
  if (draft.method === 'credit') return { paidVia: 'cash', amountPaid: 0, error: null };
  const paidVia = draft.method as Purchase['paidVia'];
  if (!draft.amount.trim()) return { paidVia, amountPaid: total, error: null };
  const amountPaid = Number(draft.amount);
  if (!Number.isInteger(amountPaid) || amountPaid < 0) {
    return { paidVia, amountPaid: 0, error: 'Enter the amount paid in whole TZS.' };
  }
  if (amountPaid > total) {
    return { paidVia, amountPaid, error: `Amount paid is more than the total (${formatTZS(total)}).` };
  }
  return { paidVia, amountPaid, error: null };
}

export function PaymentFields({
  value,
  onChange,
  total,
  idPrefix
}: {
  value: PaymentDraft;
  onChange: (value: PaymentDraft) => void;
  total: number;
  idPrefix: string;
}) {
  const payment = resolvePayment(value, total);
  const balance = Math.max(0, total - payment.amountPaid);
  return (
    <div>
      <div className="grid grid-cols-2 gap-3">
        <div className={value.method === 'credit' ? 'col-span-2' : undefined}>
          <Label htmlFor={`${idPrefix}-method`}>Payment method</Label>
          <Select
            id={`${idPrefix}-method`}
            value={value.method}
            onChange={(event) => onChange({ ...value, method: event.target.value })}
          >
            {Object.entries(PAYMENT_METHOD_LABEL).map(([method, label]) => (
              <option key={method} value={method}>
                {label}
              </option>
            ))}
            <option value="credit">Not paid yet (on credit)</option>
          </Select>
        </div>
        {value.method !== 'credit' && (
          <div>
            <Label htmlFor={`${idPrefix}-amount`}>Amount paid</Label>
            <Input
              id={`${idPrefix}-amount`}
              type="number"
              min={0}
              step={1}
              placeholder="Blank = full amount"
              value={value.amount}
              onChange={(event) => onChange({ ...value, amount: event.target.value })}
            />
          </div>
        )}
      </div>
      <p className={`mt-1.5 text-[11px] font-medium ${payment.error || balance > 0 ? 'text-berry' : 'text-muted'}`}>
        {payment.error ?? (balance > 0 ? `You will owe the supplier ${formatTZS(balance)}` : 'Fully paid')}
      </p>
    </div>
  );
}
