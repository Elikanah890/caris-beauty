'use client';

import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Boxes } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/misc';
import { apiRequest } from '@/lib/api';
import { db } from '@/lib/db';
import { formatDate, formatTZS } from '@/lib/format';
import type { PurchaseBatch } from '@/lib/types';

export function ProductBatches({ productId, refreshKey = 0 }: { productId: string; refreshKey?: number }) {
  const [rows, setRows] = useState<PurchaseBatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const localRows = useLiveQuery(
    () =>
      db.purchase_batches
        .where('productId')
        .equals(productId)
        .reverse()
        .sortBy('purchasedAt'),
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
        setRows([]);
        setError(err instanceof Error ? err.message : 'Could not load purchase batches');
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
                    {formatTZS(batch.unitCost)}/base
                  </p>
                </div>
                <p className="mt-1 text-[10px] text-muted">
                  Remaining {Number(batch.qtyRemainingBase).toLocaleString()} of{' '}
                  {Number(batch.qtyReceivedBase).toLocaleString()} base
                </p>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
