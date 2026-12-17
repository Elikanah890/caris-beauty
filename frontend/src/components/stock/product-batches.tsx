'use client';

import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Boxes } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/misc';
import { apiRequest } from '@/lib/api';
import { db } from '@/lib/db';
import { formatCost, formatDate } from '@/lib/format';
import type { CatalogProduct } from '@/lib/hooks';
import { formatBaseQty } from '@/lib/packaging';
import { defaultChoice } from '@/lib/pricing';
import type { PurchaseBatch } from '@/lib/types';

export function ProductBatches({ product, refreshKey = 0 }: { product: CatalogProduct; refreshKey?: number }) {
  const productId = product.id;
  const stockUnit = defaultChoice(product.choices);
  const [rows, setRows] = useState<PurchaseBatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const localRows = useLiveQuery(
    async () => {
      const [batches, suppliers] = await Promise.all([
        db.purchase_batches.where('productId').equals(productId).reverse().sortBy('purchasedAt'),
        db.suppliers.toArray()
      ]);
      const names = new Map(suppliers.map((supplier) => [supplier.id, supplier.name]));
      return batches.map((batch) => ({
        ...batch,
        supplierName: batch.supplierName ?? names.get(batch.supplierId ?? '') ?? null
      }));
    },
    [productId, refreshKey]
  );

  useEffect(() => {
    let active = true;
    setError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setRows(localRows ?? []);
      return () => {
        active = false;
      };
    }
    apiRequest<{ batches: PurchaseBatch[] }>(`/products/${productId}/batches`)
      .then((result) => {
        if (active) setRows(result.batches ?? []);
      })
      .catch((err: unknown) => {
        if (!active) return;
        // Fall back to the copy on this device before showing an error.
        setRows(localRows ?? []);
        if (!localRows?.length) setError(err instanceof Error ? err.message : 'Could not load purchase batches');
      });
    return () => {
      active = false;
    };
  }, [productId, refreshKey, localRows]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Purchase batches</CardTitle>
        <Badge variant="default">{rows?.length ?? 0}</Badge>
      </CardHeader>
      <CardContent>
        {rows === null ? (
          <div className="space-y-2">
            {[0, 1].map((index) => (
              <div key={index} className="h-14 animate-pulse rounded-xl bg-cream" />
            ))}
          </div>
        ) : error ? (
          <p className="rounded-xl bg-cream px-3 py-2 text-[11px] text-muted">{error}</p>
        ) : rows.length === 0 ? (
          <EmptyState
            title="No purchase batches yet"
            description="Each stock purchase will appear here with its actual landed cost."
            icon={<Boxes size={20} />}
          />
        ) : (
          <div className="space-y-2">
            {rows.map((batch) => (
              <div key={batch.id} className="rounded-xl border border-line px-3 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-ink">{batch.batchNo}</p>
                    <p className="mt-0.5 text-[10px] text-muted">
                      {formatDate(batch.purchasedAt)}
                      {batch.supplierName ? ` · ${batch.supplierName}` : ''}
                    </p>
                  </div>
                  <p className="numeric shrink-0 text-xs font-bold text-ink">
                    {formatCost(Number(batch.unitCost) * stockUnit.factor)} / {stockUnit.unitSymbol}
                  </p>
                </div>
                <p className="mt-1 text-[10px] text-muted">
                  {formatBaseQty(batch.qtyRemainingBase, product)} left of{' '}
                  {formatBaseQty(batch.qtyReceivedBase, product)} received
                </p>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
