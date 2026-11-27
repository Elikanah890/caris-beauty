'use client';

import { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/misc';
import { apiRequest } from '@/lib/api';
import { formatDateTime, formatTZS } from '@/lib/format';
import type { PriceHistoryEntry } from '@/lib/types';

const TYPE_LABEL: Record<PriceHistoryEntry['priceType'], string> = {
  selling: 'Selling price',
  purchase: 'Purchase cost',
  selling_unit: 'Unit price'
};

function priceLabel(value: number | null): string {
  return value === null || value === undefined ? 'Automatic' : formatTZS(value);
}

export function PriceHistory({ productId, refreshKey = 0 }: { productId: string; refreshKey?: number }) {
  const [rows, setRows] = useState<PriceHistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setRows([]);
      setError('Connect to the internet to see price history.');
      return () => {
        active = false;
      };
    }
    apiRequest<{ history: PriceHistoryEntry[] }>(`/products/${productId}/price-history`)
      .then((result) => {
        if (active) setRows(result.history ?? []);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setRows([]);
        setError(err instanceof Error ? err.message : 'Could not load price history');
      });
    return () => {
      active = false;
    };
  }, [productId, refreshKey]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Price history</CardTitle>
        <Badge variant="default">{rows?.length ?? 0}</Badge>
      </CardHeader>
      <CardContent>
        {rows === null ? (
          <div className="space-y-2">
            {[0, 1, 2].map((index) => (
              <div key={index} className="h-14 animate-pulse rounded-xl bg-cream" />
            ))}
          </div>
        ) : error ? (
          <p className="rounded-xl bg-cream px-3 py-2 text-[11px] text-muted">{error}</p>
        ) : rows.length === 0 ? (
          <EmptyState
            title="No price changes yet"
            description="Corrections will appear here with the old price, new price and who made the change."
            icon={<History size={20} />}
          />
        ) : (
          <div className="space-y-2">
            {rows.map((row) => (
              <div key={row.id} className="rounded-xl border border-line px-3 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-ink">
                      {TYPE_LABEL[row.priceType]}
                      {row.unitSymbol ? ` · ${row.unitSymbol}` : ''}
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted">
                      {priceLabel(row.oldPrice)} → <span className="font-semibold text-ink">{priceLabel(row.newPrice)}</span>
                    </p>
                  </div>
                  <p className="shrink-0 text-[10px] text-muted">{formatDateTime(row.createdAt)}</p>
                </div>
                <p className="mt-1 text-[10px] text-muted">
                  {row.userName ?? 'System'}
                  {row.reason ? ` · ${row.reason}` : ''}
                </p>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
