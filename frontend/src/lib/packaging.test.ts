import { describe, expect, it } from 'vitest';
import {
  formatBaseQty,
  packBreakdown,
  packagingLabel,
  productLabel,
  resolvePackaging,
  type PackagingRow
} from './packaging';
import { filterProducts } from './product-filter';
import type { Unit, UnitChoice } from './types';

const unit = (id: string, symbol: string, isBase = false): Unit => ({ id, name: id, symbol, isBase });
const UNITS = [
  unit('gram', 'g', true),
  unit('piece', 'pc', true),
  unit('kilogram', 'kg'),
  unit('bag', 'bag'),
  unit('carton', 'ctn'),
  unit('packet', 'pkt')
];
const row = (unitId: string, contains: string, ofUnitId: string, price = ''): PackagingRow => ({
  key: unitId,
  unitId,
  contains,
  ofUnitId,
  price
});
const choice = (id: string, symbol: string, factor: number, isBase = false): UnitChoice => ({
  unitId: id,
  unitName: id,
  unitSymbol: symbol,
  factor,
  pricePerUnit: 0,
  isBase
});

describe('packaging conversions', () => {
  it('turns 1 bag = 50 kg into 50,000 g and adds kilogram to the product', () => {
    expect(resolvePackaging([row('bag', '50', 'kilogram', '160000')], 'gram', UNITS)).toEqual({
      error: null,
      units: [
        { unitId: 'bag', factor: 50_000, priceOverride: 160_000 },
        { unitId: 'kilogram', factor: 1000, priceOverride: null }
      ]
    });
  });

  it('works out packs that hold other packs', () => {
    const result = resolvePackaging([row('carton', '4', 'packet'), row('packet', '6', 'piece')], 'piece', UNITS);
    expect(result.units.map((entry) => [entry.unitId, entry.factor])).toEqual([
      ['carton', 24],
      ['packet', 6]
    ]);
  });

  it.each([
    ['an empty amount', [row('bag', '', 'kilogram')], 'Enter how much'],
    ['a repeated unit', [row('bag', '50', 'kilogram'), row('bag', '25', 'kilogram')], 'listed twice'],
    ['packs that hold each other', [row('bag', '2', 'carton'), row('carton', '2', 'bag')], 'cannot be worked out'],
    ['a wrong kilogram', [row('kilogram', '900', 'gram')], 'always 1,000'],
    ['a part of a gram', [row('packet', '0.5', 'gram')], 'whole number']
  ])('rejects %s', (_name, rows, message) => {
    expect(resolvePackaging(rows, 'gram', UNITS).error).toContain(message);
  });

  it('shows stock in kilograms and bags', () => {
    const rice = {
      baseUnitName: 'gram',
      baseUnitSymbol: 'g',
      choices: [choice('gram', 'g', 1, true), choice('kilogram', 'kg', 1000), choice('bag', 'bag', 50_000)]
    };
    expect(packagingLabel(rice.choices[2]!, rice)).toBe('1 bag = 50 kg');
    expect(formatBaseQty(103_000, rice)).toBe('103 kg');
    expect(packBreakdown(103_000, rice)).toBe('2 bag + 3 kg');
    expect(packBreakdown(40_000, rice)).toBeNull();
  });
});

describe('product filter', () => {
  const products = [
    { name: 'Rice', variant: 'Kyela', segment: 'Grains', categoryId: 'food' },
    { name: 'Rice', variant: 'Mbeya', segment: 'Grains', categoryId: 'food' },
    { name: 'Soap', variant: null, segment: 'Cleaning', categoryId: 'home' }
  ];
  it('tells variants apart and filters by segment and category', () => {
    expect(filterProducts(products, { search: 'rice kyela' }).map(productLabel)).toEqual(['Rice · Kyela']);
    expect(filterProducts(products, { segment: 'Grains' })).toHaveLength(2);
    expect(filterProducts(products, { categoryId: 'home' }).map(productLabel)).toEqual(['Soap']);
  });
});
