'use client';

import { Plus, Trash2 } from 'lucide-react';
import { Button } from '../ui/button';
import { Input, Select } from '../ui/input';
import { formatQty } from '@/lib/format';
import { bulkUnitFor, resolvePackaging, standardUnitsFor, type PackagingRow } from '@/lib/packaging';
import type { Unit } from '@/lib/types';
import { uuid } from '@/lib/utils';

const PRESETS: Record<string, Array<{ label: string; unit: string; contains: number; of?: string }>> = {
  gram: [
    { label: 'Bag = 50 kg', unit: 'bag', contains: 50, of: 'kilogram' },
    { label: 'Bag = 25 kg', unit: 'bag', contains: 25, of: 'kilogram' },
    { label: 'Packet = 500 g', unit: 'packet', contains: 500 }
  ],
  millilitre: [
    { label: 'Carton = 12 L', unit: 'carton', contains: 12, of: 'litre' },
    { label: 'Bottle = 500 ml', unit: 'bottle', contains: 500 }
  ],
  piece: [
    { label: 'Carton = 12', unit: 'carton', contains: 12 },
    { label: 'Carton = 24', unit: 'carton', contains: 24 },
    { label: 'Dozen', unit: 'dozen', contains: 12 },
    { label: 'Packet = 6', unit: 'packet', contains: 6 }
  ]
};

/** Edits "1 bag = 50 kg" rows; the base-unit factor is worked out for the user. */
export function PackagingEditor({
  rows,
  onChange,
  baseUnitId,
  units,
  lockedPrices = []
}: {
  rows: PackagingRow[];
  onChange: (rows: PackagingRow[]) => void;
  baseUnitId: string;
  units: Unit[];
  /** Units whose price is changed in "Edit prices", so the change is logged. */
  lockedPrices?: string[];
}) {
  const baseUnit = units.find((unit) => unit.id === baseUnitId);
  const bulk = bulkUnitFor(baseUnit, units);
  const resolved = resolvePackaging(rows, baseUnitId, units);
  const patch = (key: string, change: Partial<PackagingRow>) =>
    onChange(rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
  const add = (unitId: string, contains: string, ofUnitId: string) =>
    onChange([...rows, { key: uuid(), unitId, contains, ofUnitId, price: '' }]);

  const presets = (PRESETS[baseUnit?.name ?? ''] ?? []).flatMap((preset) => {
    const unit = units.find((entry) => entry.name === preset.unit);
    const of = preset.of ? units.find((entry) => entry.name === preset.of) : baseUnit;
    if (!unit || !of || rows.some((row) => row.unitId === unit.id)) return [];
    return [{ ...preset, unitId: unit.id, ofUnitId: of.id }];
  });

  return (
    <div className="rounded-2xl border border-line p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-ink">Packaging</p>
          <p className="text-[10px] text-muted">
            How you buy and sell it, e.g. 1 bag = 50 kg. Stock converts automatically.
          </p>
        </div>
        <Button
          type="button"
          variant="soft"
          size="sm"
          className="shrink-0"
          onClick={() => add('', '', bulk?.id ?? baseUnitId)}
        >
          <Plus size={13} /> Add
        </Button>
      </div>

      {presets.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {presets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => add(preset.unitId, String(preset.contains), preset.ofUnitId)}
              className="rounded-full border border-line bg-white px-2.5 py-1 text-[10px] font-medium text-muted transition hover:border-brand-300 hover:text-ink"
            >
              + {preset.label}
            </button>
          ))}
        </div>
      )}

      {rows.length === 0 && (
        <p className="rounded-xl bg-cream px-3 py-2 text-[11px] text-muted">
          No packaging yet. This product is bought and sold per {(bulk ?? baseUnit)?.name ?? 'piece'}.
        </p>
      )}

      {rows.map((row) => {
        const factor = resolved.units.find((unit) => unit.unitId === row.unitId)?.factor;
        const standardIds = standardUnitsFor(baseUnit, units).map((unit) => unit.id);
        const innerOptions = units.filter(
          (unit) =>
            unit.id === baseUnitId ||
            (unit.id !== row.unitId &&
              (standardIds.includes(unit.id) || rows.some((other) => other.unitId === unit.id)))
        );
        const locked = lockedPrices.includes(row.unitId);
        return (
          <div key={row.key} className="mt-2 rounded-xl border border-line bg-white p-2.5">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-ink">1</span>
              <Select
                value={row.unitId}
                aria-label="Packaging unit"
                className="h-9 min-w-0 flex-1 py-1 text-xs"
                onChange={(event) => patch(row.key, { unitId: event.target.value })}
              >
                <option value="">Choose</option>
                {units
                  .filter((unit) => !unit.isBase)
                  .map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
              </Select>
              <span className="text-xs font-semibold text-ink">=</span>
              <Input
                type="number"
                min={0}
                step="any"
                value={row.contains}
                aria-label="How much it holds"
                placeholder="50"
                className="h-9 w-20 py-1 text-xs"
                onChange={(event) => patch(row.key, { contains: event.target.value })}
              />
              <Select
                value={row.ofUnitId}
                aria-label="Contents unit"
                className="h-9 min-w-0 flex-1 py-1 text-xs"
                onChange={(event) => patch(row.key, { ofUnitId: event.target.value })}
              >
                {innerOptions.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {unit.name}
                  </option>
                ))}
              </Select>
              <button
                type="button"
                onClick={() => onChange(rows.filter((other) => other.key !== row.key))}
                className="flex h-9 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-[#fbecef] hover:text-berry"
                aria-label="Remove packaging"
              >
                <Trash2 size={14} />
              </button>
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <p className="text-[10px] text-muted">
                {factor ? `Counts as ${formatQty(factor)} ${baseUnit?.symbol ?? ''} in stock` : ' '}
              </p>
              {locked ? (
                <p className="text-[10px] text-muted">Price: use Edit prices</p>
              ) : (
                <Input
                  type="number"
                  min={0}
                  step={1}
                  value={row.price}
                  aria-label="Selling price"
                  placeholder="Selling price (auto)"
                  className="h-8 w-40 py-1 text-[11px]"
                  onChange={(event) => patch(row.key, { price: event.target.value })}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
