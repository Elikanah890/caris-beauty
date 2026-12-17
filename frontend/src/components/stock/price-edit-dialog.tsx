'use client';

import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Loader2, PencilLine } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { db } from '@/lib/db';
import { apiRequest } from '@/lib/api';
import { pullAll } from '@/lib/sync';
import { formatCost, formatTZS } from '@/lib/format';
import { packagingLabel } from '@/lib/packaging';
import { defaultChoice, roundUnitCost } from '@/lib/pricing';
import type { CatalogProduct } from '@/lib/hooks';
import type { Product } from '@/lib/types';

export function PriceEditDialog({
  product,
  open,
  onOpenChange,
  onSaved
}: {
  product: CatalogProduct;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  const conversions = useLiveQuery(
    () => db.product_units.where('productId').equals(product.id).toArray(),
    [product.id]
  );
  const [pricePerBase, setPricePerBase] = useState('');
  // Cost is shown per kg / L / piece: per gram it is a fraction of a shilling.
  const costUnit = defaultChoice(product.choices);
  const currentCost = Number((Number(product.costPerBase) * costUnit.factor).toFixed(2));
  const [costPerUnit, setCostPerUnit] = useState('');
  const [unitPrices, setUnitPrices] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Fill the form once per opening: a background sync must not wipe what is being typed.
  // Holds the cost the form was filled with; null until then.
  const filledCost = useRef<number | null>(null);
  useEffect(() => {
    if (!open) filledCost.current = null;
    if (!open || !conversions || filledCost.current !== null) return;
    filledCost.current = currentCost;
    setPricePerBase(String(product.pricePerBase));
    setCostPerUnit(String(currentCost));
    setReason('');
    setError(null);
    const next: Record<string, string> = {};
    for (const conversion of conversions) {
      next[conversion.unitId] =
        conversion.priceOverride === null || conversion.priceOverride === undefined
          ? ''
          : String(conversion.priceOverride);
    }
    setUnitPrices(next);
  }, [open, product.pricePerBase, currentCost, conversions]);

  const unitRows = (conversions ?? []).map((conversion) => {
    const choice = product.choices.find((entry) => entry.unitId === conversion.unitId);
    return {
      unitId: conversion.unitId,
      unitName: choice?.unitName ?? conversion.unitName ?? 'Unit',
      unitSymbol: choice?.unitSymbol ?? conversion.unitSymbol ?? '',
      label: choice ? packagingLabel(choice, product) : '',
      currentOverride: conversion.priceOverride
    };
  });

  const submit = async () => {
    setError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('Price changes need internet so the history is saved.');
      return;
    }

    const price = Number(pricePerBase);
    const cost = Number(costPerUnit);
    if (!pricePerBase.trim() || !Number.isInteger(price) || price < 0) {
      setError('Enter a valid selling price (whole TZS, 0 or more).');
      return;
    }
    if (!costPerUnit.trim() || !Number.isFinite(cost) || cost < 0) {
      setError('Enter a valid purchase cost (0 or more).');
      return;
    }

    const unitPayload: Array<{ unitId: string; priceOverride: number | null }> = [];
    for (const row of unitRows) {
      const raw = (unitPrices[row.unitId] ?? '').trim();
      if (!raw) {
        unitPayload.push({ unitId: row.unitId, priceOverride: null });
        continue;
      }
      const value = Number(raw);
      if (!Number.isInteger(value) || value < 0) {
        setError(`Enter a valid price for ${row.unitName}, or leave it blank for automatic pricing.`);
        return;
      }
      unitPayload.push({ unitId: row.unitId, priceOverride: value });
    }

    setSaving(true);
    try {
      await apiRequest<{ product: Product }>(`/products/${product.id}/prices`, {
        method: 'PATCH',
        body: {
          pricePerBase: price,
          // Untouched cost is left out, so rounding for display never changes it.
          ...(cost === filledCost.current ? {} : { costPerBase: roundUnitCost(cost / costUnit.factor) }),
          unitPrices: unitPayload,
          reason: reason.trim() || null
        }
      });
      await pullAll().catch(() => undefined);
      toast.success('Prices updated', product.name);
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update prices');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Edit prices · ${product.name}`}
      description="Correct a selling price or purchase cost. Completed sales keep their original values."
      size="lg"
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="price-selling">Selling price per {product.baseUnitSymbol ?? 'base'}</Label>
            <Input
              id="price-selling"
              type="number"
              min={0}
              step={1}
              value={pricePerBase}
              onChange={(event) => setPricePerBase(event.target.value)}
            />
            <p className="mt-1 text-[10px] text-muted">Current: {formatTZS(product.pricePerBase)}</p>
          </div>
          <div>
            <Label htmlFor="price-cost">Purchase cost per {costUnit.unitSymbol}</Label>
            <Input
              id="price-cost"
              type="number"
              min={0}
              step="any"
              value={costPerUnit}
              onChange={(event) => setCostPerUnit(event.target.value)}
            />
            <p className="mt-1 text-[10px] text-muted">Current: {formatCost(currentCost)}</p>
          </div>
        </div>

        {unitRows.length > 0 && (
          <div>
            <p className="text-xs font-semibold text-ink">Selling unit prices</p>
            <p className="mt-0.5 text-[10px] text-muted">
              Leave blank to calculate it from the {product.baseUnitSymbol ?? 'base'} price. Set a value when this unit has its own price.
            </p>
            <div className="mt-2 space-y-2">
              {unitRows.map((row) => (
                <div key={row.unitId} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-ink">
                      {row.unitName} ({row.unitSymbol})
                    </p>
                    <p className="text-[10px] text-muted">
                      {row.label} · current{' '}
                      {row.currentOverride === null || row.currentOverride === undefined
                        ? 'automatic'
                        : formatTZS(row.currentOverride)}
                    </p>
                  </div>
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    className="w-28"
                    placeholder="Auto"
                    value={unitPrices[row.unitId] ?? ''}
                    onChange={(event) =>
                      setUnitPrices((current) => ({ ...current, [row.unitId]: event.target.value }))
                    }
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        <div>
          <Label htmlFor="price-reason">Reason (optional)</Label>
          <Input
            id="price-reason"
            placeholder="e.g. supplier price changed, entry mistake"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <p className="mt-1 text-[10px] text-muted">
            The previous price, new price, your name and the time are saved in price history.
          </p>
        </div>

        {error && (
          <p className="rounded-xl border border-[#f0cdd5] bg-[#fbecef] px-3 py-2 text-xs font-medium text-berry">
            {error}
          </p>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <PencilLine size={15} />}
            Save prices
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
