import { defaultChoice } from './pricing';
import { formatQty } from './format';
import type { Unit, UnitChoice } from './types';

/**
 * Stock is always counted in a small base unit (gram, millilitre, piece).
 * Packaging says how many base units one bag, carton or kilogram holds.
 */

/** Conversions that are the same for every product. */
const STANDARD: Record<string, Record<string, number>> = {
  gram: { kilogram: 1000 },
  millilitre: { litre: 1000 },
  piece: { dozen: 12, pair: 2 }
};

/** The unit people actually count in when stock is kept in grams or millilitres. */
const BULK: Record<string, { name: string; symbol: string }> = {
  gram: { name: 'kilogram', symbol: 'kg' },
  millilitre: { name: 'litre', symbol: 'L' }
};

export interface PackagingRow {
  key: string;
  unitId: string;
  /** How many of `ofUnitId` one pack holds, e.g. 50 (kg). */
  contains: string;
  ofUnitId: string;
  /** Selling price for one pack; blank = calculated from the base price. */
  price: string;
}

export interface ResolvedPackaging {
  unitId: string;
  factor: number;
  priceOverride: number | null;
}

export function bulkUnitFor(baseUnit: Unit | undefined, units: Unit[]): Unit | undefined {
  const bulk = baseUnit && BULK[baseUnit.name];
  return bulk ? units.find((unit) => unit.name === bulk.name) : undefined;
}

export function standardUnitsFor(baseUnit: Unit | undefined, units: Unit[]): Unit[] {
  const names = Object.keys((baseUnit && STANDARD[baseUnit.name]) ?? {});
  return units.filter((unit) => names.includes(unit.name));
}

/**
 * Turn "1 bag = 50 kg" rows into base-unit factors (1 bag = 50,000 g). Packs may
 * hold other packs (carton of boxes). A standard unit used inside a row, such
 * as kilogram, is added to the product so it can be bought and sold in it too.
 */
export function resolvePackaging(
  rows: PackagingRow[],
  baseUnitId: string,
  units: Unit[]
): { units: ResolvedPackaging[]; error: string | null } {
  const unitById = new Map(units.map((unit) => [unit.id, unit]));
  const base = unitById.get(baseUnitId);
  const standard = (base && STANDARD[base.name]) ?? {};
  const active = rows.filter((row) => row.unitId || row.contains.trim());
  const rowByUnit = new Map<string, PackagingRow>();
  const nameOf = (id: string) => unitById.get(id)?.name ?? 'unit';
  const fail = (error: string) => ({ units: [], error });

  for (const row of active) {
    if (!row.unitId) return fail('Choose a packaging unit, or remove the empty row.');
    if (rowByUnit.has(row.unitId)) return fail(`${nameOf(row.unitId)} is listed twice.`);
    rowByUnit.set(row.unitId, row);
  }

  const factorOf = (unitId: string, path: string[]): number | null => {
    if (unitId === baseUnitId) return 1;
    if (path.includes(unitId)) return null;
    const row = rowByUnit.get(unitId);
    if (!row) return standard[nameOf(unitId)] ?? null;
    const inner = factorOf(row.ofUnitId || baseUnitId, [...path, unitId]);
    return inner === null ? null : Number(row.contains) * inner;
  };

  const resolved: ResolvedPackaging[] = [];
  for (const row of active) {
    const name = nameOf(row.unitId);
    const contains = Number(row.contains);
    if (!row.contains.trim() || !Number.isFinite(contains) || contains <= 0) {
      return fail(`Enter how much 1 ${name} holds.`);
    }
    const raw = factorOf(row.unitId, []);
    if (raw === null) return fail(`1 ${name} cannot be worked out from ${nameOf(row.ofUnitId)}.`);
    const factor = Math.round(raw);
    if (factor < 1 || Math.abs(raw - factor) > 1e-6) {
      return fail(`1 ${name} must hold a whole number of ${base?.name ?? 'base unit'}s.`);
    }
    if ((name === 'kilogram' || name === 'litre') && standard[name] && factor !== standard[name]) {
      return fail(`1 ${name} is always ${formatQty(standard[name]!)} ${base?.name}s.`);
    }
    const price = row.price.trim();
    if (price && (!Number.isInteger(Number(price)) || Number(price) < 0)) {
      return fail(`Enter the ${name} selling price in whole TZS, or leave it blank.`);
    }
    resolved.push({ unitId: row.unitId, factor, priceOverride: price ? Number(price) : null });
  }

  for (const row of active) {
    const inner = row.ofUnitId;
    if (!inner || inner === baseUnitId || resolved.some((unit) => unit.unitId === inner)) continue;
    const factor = standard[nameOf(inner)];
    if (factor) resolved.push({ unitId: inner, factor, priceOverride: null });
  }
  return { units: resolved, error: null };
}

/** What one pack holds in everyday units: a 50,000 g bag holds 50 kg. */
export function packContents(
  factor: number,
  baseUnitName: string | null | undefined,
  baseUnitSymbol: string | null | undefined
): { contains: number; unitName: string; symbol: string } {
  const bulk = BULK[baseUnitName ?? ''];
  if (bulk && factor > 1000 && factor % 1000 === 0) {
    return { contains: factor / 1000, unitName: bulk.name, symbol: bulk.symbol };
  }
  return { contains: factor, unitName: baseUnitName ?? 'piece', symbol: baseUnitSymbol ?? 'pc' };
}

interface PackagedProduct {
  baseUnitName?: string | null;
  baseUnitSymbol?: string | null;
  choices: UnitChoice[];
}

/** "1 bag = 50 kg" */
export function packagingLabel(choice: UnitChoice, product: PackagedProduct): string {
  const { contains, symbol } = packContents(choice.factor, product.baseUnitName, product.baseUnitSymbol);
  return `1 ${choice.unitSymbol} = ${formatQty(contains)} ${symbol}`;
}

/** Base quantity in the unit staff count in: 100,000 g → "100 kg". */
export function formatBaseQty(qtyBase: number, product: PackagedProduct): string {
  const primary = defaultChoice(product.choices);
  return `${formatQty(Number(qtyBase) / primary.factor)} ${primary.unitSymbol}`;
}

/** Stock in whole packs plus the loose remainder: "2 bag + 3 kg". Null when there are no packs. */
export function packBreakdown(stockBase: number, product: PackagedProduct): string | null {
  const primary = defaultChoice(product.choices);
  const largest = product.choices.reduce((best, choice) => (choice.factor > best.factor ? choice : best), primary);
  if (largest.factor <= primary.factor || stockBase < largest.factor) return null;
  const packs = Math.floor(stockBase / largest.factor);
  const loose = stockBase - packs * largest.factor;
  return `${formatQty(packs)} ${largest.unitSymbol}${loose > 0 ? ` + ${formatBaseQty(loose, product)}` : ''}`;
}

/** Name with its variant: "Rice · Kyela". */
export function productLabel(product: { name: string; variant?: string | null }): string {
  return product.variant ? `${product.name} · ${product.variant}` : product.name;
}
