'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import type { CatalogProduct } from '@/lib/hooks';
import { formatBaseQty, productLabel } from '@/lib/packaging';
import { filterProducts, productSegments } from '@/lib/product-filter';
import type { Category } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Tick several products at once and add them all to a purchase. */
export function ProductPicker({
  open,
  onClose,
  products,
  categories,
  addedIds,
  onAdd
}: {
  open: boolean;
  onClose: () => void;
  products: CatalogProduct[];
  categories: Category[];
  /** Products already on the purchase. */
  addedIds: string[];
  onAdd: (products: CatalogProduct[]) => void;
}) {
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [segment, setSegment] = useState('');
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setCategoryId('');
    setSegment('');
    setPicked([]);
  }, [open]);

  const segments = useMemo(() => productSegments(products), [products]);
  const visible = filterProducts(products, { search, categoryId, segment });
  const selectable = visible.filter((product) => !addedIds.includes(product.id));
  const allPicked = selectable.length > 0 && selectable.every((product) => picked.includes(product.id));

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Bulk purchase: choose products"
      description="Tick everything on the delivery, then enter quantities and prices."
      size="lg"
    >
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search products"
            aria-label="Search products"
            className="pl-9"
          />
        </div>
        <Select value={categoryId} aria-label="Category" onChange={(event) => setCategoryId(event.target.value)}>
          <option value="">All categories</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </Select>
        <Select value={segment} aria-label="Segment" onChange={(event) => setSegment(event.target.value)}>
          <option value="">All segments</option>
          {segments.map((entry) => (
            <option key={entry} value={entry}>
              {entry}
            </option>
          ))}
        </Select>
      </div>

      <div className="mt-3 flex items-center justify-between text-[11px] text-muted">
        <span>
          {visible.length} product{visible.length === 1 ? '' : 's'}
        </span>
        <button
          type="button"
          disabled={selectable.length === 0}
          className="font-semibold text-brand-700 underline disabled:opacity-40"
          onClick={() => {
            const ids = selectable.map((product) => product.id);
            setPicked((current) =>
              allPicked ? current.filter((id) => !ids.includes(id)) : [...new Set([...current, ...ids])]
            );
          }}
        >
          {allPicked ? 'Clear these' : 'Select all shown'}
        </button>
      </div>

      <div className="mt-2 max-h-[45vh] divide-y divide-line/70 overflow-y-auto rounded-2xl border border-line">
        {visible.length === 0 && <p className="p-4 text-center text-xs text-muted">No products match.</p>}
        {visible.map((product) => {
          const added = addedIds.includes(product.id);
          const checked = added || picked.includes(product.id);
          return (
            <label
              key={product.id}
              className={cn(
                'flex items-center gap-3 px-3 py-2.5',
                added ? 'opacity-50' : 'cursor-pointer hover:bg-cream/40'
              )}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={added}
                className="peer sr-only"
                onChange={() =>
                  setPicked((current) =>
                    current.includes(product.id)
                      ? current.filter((id) => id !== product.id)
                      : [...current, product.id]
                  )
                }
              />
              <span
                className={cn(
                  'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border peer-focus-visible:ring-2 peer-focus-visible:ring-brand-300',
                  checked ? 'border-brand-600 bg-brand-600 text-white' : 'border-line bg-white'
                )}
              >
                {checked && <Check size={13} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold text-ink">{productLabel(product)}</span>
                <span className="block text-[10px] text-muted">
                  {added
                    ? 'Already added'
                    : [product.categoryName, product.segment].filter(Boolean).join(' · ') || 'No category'}
                </span>
              </span>
              <span className="numeric shrink-0 text-[10px] text-muted">
                {formatBaseQty(product.stockBase, product)} in stock
              </span>
            </label>
          );
        })}
      </div>

      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={picked.length === 0}
          onClick={() => {
            onAdd(products.filter((product) => picked.includes(product.id)));
            onClose();
          }}
        >
          Add {picked.length || ''} product{picked.length === 1 ? '' : 's'}
        </Button>
      </div>
    </Dialog>
  );
}
