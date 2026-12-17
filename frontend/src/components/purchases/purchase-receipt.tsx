'use client';

import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CheckCircle2, Download, Loader2, Printer } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { formatDateTime, formatTZS } from '@/lib/format';
import {
  loadPurchaseReceipt,
  purchaseReceiptPdf,
  receiptFileName,
  receiptTotals,
  type PurchaseReceipt
} from '@/lib/purchase-receipt';
import { cn } from '@/lib/utils';
import type { PurchaseItem } from '@/lib/types';

export function usePurchaseReceipt(purchaseId: string | null) {
  return useLiveQuery(
    () => (purchaseId ? loadPurchaseReceipt(purchaseId) : Promise.resolve(null)),
    [purchaseId]
  );
}

/** The receipt on screen, with its PDF generated and ready to print or save. */
export function PurchaseReceiptView({
  receipt,
  onReturnItem
}: {
  receipt: PurchaseReceipt;
  onReturnItem?: (item: PurchaseItem) => void;
}) {
  // Built up front: browsers block a print tab opened after waiting on a click.
  const [pdf, setPdf] = useState<{ save: () => void; printUrl: string } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let printUrl: string | null = null;
    setPdf(null);
    setFailed(false);
    Promise.all([purchaseReceiptPdf(receipt), purchaseReceiptPdf(receipt)])
      .then(([file, printable]) => {
        if (!active) return;
        printable.autoPrint();
        printUrl = URL.createObjectURL(printable.output('blob'));
        setPdf({ save: () => void file.save(receiptFileName(receipt)), printUrl });
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
      // Leave a just-opened print tab time to load the file.
      const url = printUrl;
      if (url) setTimeout(() => URL.revokeObjectURL(url), 60_000);
    };
  }, [receipt]);

  const print = () => {
    if (pdf && !window.open(pdf.printUrl, '_blank')) {
      toast.error('Allow pop-ups to print', 'Or download the PDF and print it from there.');
    }
  };

  const details: Array<[string, string]> = [
    ['Supplier', receipt.supplierName],
    ['Invoice number', receipt.invoiceNo],
    ['Purchase date', formatDateTime(receipt.purchasedAt)],
    ['Recorded by', receipt.recordedBy]
  ];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={print} disabled={!pdf}>
          {pdf || failed ? <Printer size={14} /> : <Loader2 size={14} className="animate-spin" />} Print
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => pdf?.save()} disabled={!pdf}>
          <Download size={14} /> Download PDF
        </Button>
        {failed && (
          <p className="text-[11px] font-medium text-berry">
            Could not create the PDF. The purchase itself is saved.
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 rounded-xl border border-line px-3 py-2.5 sm:grid-cols-4">
        {details.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <p className="text-[9px] uppercase tracking-wide text-muted">{label}</p>
            <p className="mt-0.5 break-words text-[11px] font-semibold text-ink">{value}</p>
          </div>
        ))}
      </div>

      <div className="mt-2 space-y-1">
        {receipt.lines.map((line) => (
          <div key={line.item.id} className="rounded-xl border border-line px-3 py-2">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 text-xs font-semibold text-ink">{line.name}</p>
              <p className="numeric shrink-0 text-xs font-bold text-ink">{formatTZS(line.actualTotal)}</p>
            </div>
            <p className="mt-0.5 text-[10px] text-muted">
              {line.quantity}
              {line.stockQuantity ? ` = ${line.stockQuantity}` : ''} · bought at {line.buyingPrice}
            </p>
            <p className="text-[10px] text-muted">
              Actual cost <span className="font-semibold text-ink">{line.actualPerPack}</span>
              {line.actualPerStockUnit ? ` · ${line.actualPerStockUnit}` : ''}
            </p>
            {onReturnItem && receipt.purchase.status === 'received' && (
              <button
                type="button"
                onClick={() => onReturnItem(line.item)}
                className="mt-1 text-[10px] font-semibold text-brand-700 underline"
              >
                Return to supplier
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="mt-3 space-y-1 rounded-xl bg-cream/60 px-3 py-2.5 text-[11px] text-muted">
        {receiptTotals(receipt).map((row) => (
          <div
            key={row.label}
            className={cn('flex justify-between gap-3', row.strong && 'border-t border-line pt-1 text-xs font-bold text-ink')}
          >
            <span>{row.label}</span>
            <span className={cn('numeric', !row.strong && 'font-semibold text-ink')}>{row.value}</span>
          </div>
        ))}
      </div>
      {receipt.purchase.notes && <p className="mt-2 text-[11px] text-muted">{receipt.purchase.notes}</p>}
    </div>
  );
}

/** Shown straight after a purchase is recorded, and when an earlier one is opened (`saved={false}`). */
export function PurchaseReceiptDialog({
  purchaseId,
  onClose,
  saved = true
}: {
  purchaseId: string | null;
  onClose: () => void;
  saved?: boolean;
}) {
  const receipt = usePurchaseReceipt(purchaseId);
  return (
    <Dialog
      open={Boolean(purchaseId && receipt)}
      onOpenChange={(open) => !open && onClose()}
      title="Purchase receipt"
      size="lg"
    >
      {saved && (
        <div className="mb-3 flex items-center gap-2 rounded-2xl bg-[#eef4ec] px-3 py-2.5 text-moss">
          <CheckCircle2 size={18} />
          <p className="text-xs font-semibold">Purchase recorded and stock updated</p>
        </div>
      )}
      {receipt && <PurchaseReceiptView receipt={receipt} />}
      <div className="mt-4 flex justify-end">
        <Button type="button" onClick={onClose}>
          Done
        </Button>
      </div>
    </Dialog>
  );
}
