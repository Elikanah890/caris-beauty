'use client';

import { useEffect, useState } from 'react';
import { Loader2, PencilLine } from 'lucide-react';
import { Dialog } from '../ui/dialog';
import { Button } from '../ui/button';
import { Input, Label, Select } from '../ui/input';
import { toast } from '../ui/toast';
import { PackagingEditor } from './packaging-editor';
import { useCatalog, type CatalogProduct } from '@/lib/hooks';
import { apiRequest } from '@/lib/api';
import { pullAll, requestSync } from '@/lib/sync';
import { eatDateKey } from '@/lib/format';
import { packContents, resolvePackaging, type PackagingRow } from '@/lib/packaging';
import { defaultChoice } from '@/lib/pricing';
import type { Product } from '@/lib/types';

interface Details {
  name: string;
  sku: string;
  barcode: string;
  categoryId: string;
  segment: string;
  variant: string;
  reorder: string;
  expiryDate: string;
}

/** Owner edits to a product's name, grouping and packaging. Prices and stock have their own dialogs. */
export function EditProductDialog({
  product,
  open,
  onOpenChange
}: {
  product: CatalogProduct;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const catalog = useCatalog();
  const units = catalog?.units ?? [];
  const primary = defaultChoice(product.choices);
  const [details, setDetails] = useState<Details | null>(null);
  const [packaging, setPackaging] = useState<PackagingRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const segments = [...new Set((catalog?.products ?? []).map((entry) => entry.segment).filter(Boolean))] as string[];

  // Load once per opening, so a background sync cannot wipe what is being typed.
  useEffect(() => {
    if (!open) return;
    setDetails({
      name: product.name,
      sku: product.sku ?? '',
      barcode: product.barcode ?? '',
      categoryId: product.categoryId ?? '',
      segment: product.segment ?? '',
      variant: product.variant ?? '',
      reorder: String(product.reorderLevelBase / primary.factor),
      expiryDate: product.expiryDate ? eatDateKey(product.expiryDate) : ''
    });
    setPackaging(
      product.choices
        .filter((choice) => !choice.isBase)
        .map((choice) => {
          const contents = packContents(choice.factor, product.baseUnitName, product.baseUnitSymbol);
          const inner = units.find((unit) => unit.name === contents.unitName);
          return {
            key: choice.unitId,
            unitId: choice.unitId,
            contains: String(contents.contains),
            ofUnitId: inner?.id ?? product.baseUnitId,
            price: ''
          };
        })
    );
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, product.id]);

  if (!details) return null;
  const set = (change: Partial<Details>) => setDetails({ ...details, ...change });

  const save = async () => {
    setError(null);
    if (!navigator.onLine) {
      setError('Editing a product needs internet.');
      return;
    }
    if (!details.name.trim()) {
      setError('Enter the product name.');
      return;
    }
    const reorder = Number(details.reorder);
    if (!Number.isFinite(reorder) || reorder < 0) {
      setError('Enter a valid reorder level.');
      return;
    }
    const resolved = resolvePackaging(packaging, product.baseUnitId, units);
    if (resolved.error) {
      setError(resolved.error);
      return;
    }
    // Keep prices that already exist; only packaging added here sets its own.
    const existing = new Map(
      (catalog?.conversions ?? [])
        .filter((row) => row.productId === product.id)
        .map((row) => [row.unitId, row.priceOverride ?? null])
    );
    setSaving(true);
    try {
      await apiRequest<{ product: Product }>(`/products/${product.id}`, {
        method: 'PATCH',
        body: {
          name: details.name.trim(),
          sku: details.sku.trim() || null,
          barcode: details.barcode.trim() || null,
          categoryId: details.categoryId || null,
          segment: details.segment.trim() || null,
          variant: details.variant.trim() || null,
          reorderLevelBase: Math.round(reorder * primary.factor),
          expiryDate: details.expiryDate || null,
          units: resolved.units.map((unit) => ({
            ...unit,
            // A new pack left on "auto" follows the exact kg/L price, not the
            // per-gram price, which is rounded to whole shillings.
            priceOverride: existing.has(unit.unitId)
              ? existing.get(unit.unitId)
              : unit.priceOverride ??
                (primary.isBase ? null : Math.round((primary.pricePerUnit * unit.factor) / primary.factor))
          }))
        }
      });
      await pullAll().catch(() => requestSync(200));
      toast.success('Product updated', details.name.trim());
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the product');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Edit product" size="lg">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="edit-name">Product name</Label>
            <Input id="edit-name" value={details.name} onChange={(event) => set({ name: event.target.value })} />
          </div>
          <div>
            <Label htmlFor="edit-category">Category</Label>
            <Select
              id="edit-category"
              value={details.categoryId}
              onChange={(event) => set({ categoryId: event.target.value })}
            >
              <option value="">Uncategorised</option>
              {(catalog?.categories ?? []).map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="edit-segment">Segment</Label>
            <Input
              id="edit-segment"
              list="edit-segments"
              placeholder="e.g. Grains, Beverages"
              value={details.segment}
              onChange={(event) => set({ segment: event.target.value })}
            />
            <datalist id="edit-segments">
              {segments.map((segment) => (
                <option key={segment} value={segment} />
              ))}
            </datalist>
          </div>
          <div>
            <Label htmlFor="edit-variant">Variant</Label>
            <Input
              id="edit-variant"
              placeholder="e.g. Kyela, 500 ml"
              value={details.variant}
              onChange={(event) => set({ variant: event.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="edit-reorder">Reorder level ({primary.unitSymbol})</Label>
            <Input
              id="edit-reorder"
              type="number"
              min={0}
              step="any"
              value={details.reorder}
              onChange={(event) => set({ reorder: event.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="edit-sku">SKU</Label>
            <Input id="edit-sku" value={details.sku} onChange={(event) => set({ sku: event.target.value })} />
          </div>
          <div>
            <Label htmlFor="edit-barcode">Barcode</Label>
            <Input
              id="edit-barcode"
              value={details.barcode}
              onChange={(event) => set({ barcode: event.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="edit-expiry">Expiry date</Label>
            <Input
              id="edit-expiry"
              type="date"
              value={details.expiryDate}
              onChange={(event) => set({ expiryDate: event.target.value })}
            />
          </div>
        </div>

        <PackagingEditor
          rows={packaging}
          onChange={setPackaging}
          baseUnitId={product.baseUnitId}
          units={units}
          lockedPrices={product.choices.map((choice) => choice.unitId)}
        />
        <p className="text-[10px] text-muted">
          Stock is counted in {product.baseUnitName ?? 'base units'}. Changing packaging does not change stock already
          received.
        </p>

        {error && (
          <p className="rounded-xl border border-[#f0cdd5] bg-[#fbecef] px-3 py-2 text-xs font-medium text-berry">
            {error}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <PencilLine size={15} />} Save product
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
