import { describe, expect, it } from 'vitest';
import { resolvePayment } from '@/components/purchases/payment-fields';
import { allocateLandedCosts } from './pricing';
import { buildPurchaseReceipt, purchaseReceiptPdf, receiptFileName, receiptTotals } from './purchase-receipt';
import { buyingCostHistory, purchaseMoney } from './purchases';
import { purchaseReport, stockValuation, type ReportSnapshot } from './reports';
import type { Product, ProductUnit, Purchase, PurchaseItem, Supplier, Unit } from './types';

const UNITS: Unit[] = [
  { id: 'gram', name: 'gram', symbol: 'g', isBase: true },
  { id: 'kilogram', name: 'kilogram', symbol: 'kg', isBase: false },
  { id: 'bag', name: 'bag', symbol: 'bag', isBase: false },
  { id: 'piece', name: 'piece', symbol: 'pc', isBase: true }
];
const product = (overrides: Partial<Product>): Product => ({
  id: 'rice',
  name: 'Rice',
  variant: 'Kyela',
  baseUnitId: 'gram',
  costPerBase: 2.45,
  pricePerBase: 3,
  reorderLevelBase: 0,
  isActive: true,
  ...overrides
});
const PRODUCTS = [product({}), product({ id: 'soap', name: 'Soap', variant: null, baseUnitId: 'piece', costPerBase: 980 })];
const RICE_UNITS: ProductUnit[] = [
  { id: 'u1', productId: 'rice', unitId: 'kilogram', factor: 1000, priceOverride: 3200 },
  { id: 'u2', productId: 'rice', unitId: 'bag', factor: 50_000, priceOverride: 155_000 }
];
// 2 bags at 120,000 + 60 soaps at 1,000, 20,000 transport, 5,000 other, 10,000 discount.
const [riceCost, soapCost] = allocateLandedCosts([240_000, 60_000], 25_000, 10_000);
const ITEMS: PurchaseItem[] = [
  {
    id: 'i1', purchaseId: 'p1', productId: 'rice', productName: 'Rice', unitId: 'bag', unitSymbol: 'bag',
    qty: 2, qtyBase: 100_000, factor: 50_000, costPerBase: 2.4, lineTotal: 240_000, ...riceCost
  },
  {
    id: 'i2', purchaseId: 'p1', productId: 'soap', productName: 'Soap', unitId: 'piece', unitSymbol: 'pc',
    qty: 60, qtyBase: 60, factor: 1, costPerBase: 1000, lineTotal: 60_000, ...soapCost
  }
];
const PURCHASE: Purchase = {
  id: 'p1', supplierId: 's1', deviceId: null, reference: 'INV 77', totalCost: 300_000, discount: 10_000,
  transportCost: 20_000, loadingCost: 0, otherCost: 5000, extraCostTotal: 25_000, paidVia: 'mpesa',
  amountPaid: 200_000, status: 'received', createdBy: 'u', createdByName: 'Neema',
  purchasedAt: '2026-12-10T09:00:00.000Z', items: []
};
const SUPPLIER: Supplier = { id: 's1', name: 'Mbeya Millers', phone: '+255700000001' };

describe('purchase money', () => {
  it('shares transport and discount so the lines add up to the grand total', () => {
    expect(riceCost!.actualLineTotal + soapCost!.actualLineTotal).toBe(315_000);
    expect(riceCost!.actualLineTotal).toBe(252_000);
  });

  it('works out the outstanding balance, less goods returned', () => {
    expect(purchaseMoney(PURCHASE)).toMatchObject({ total: 315_000, paid: 200_000, outstanding: 115_000 });
    expect(purchaseMoney(PURCHASE, 50_000).outstanding).toBe(65_000);
    expect(purchaseMoney({ ...PURCHASE, status: 'voided' }).outstanding).toBe(0);
  });

  it('never invents a debt for purchases saved before payments were recorded', () => {
    expect(purchaseMoney({ ...PURCHASE, paidVia: null, amountPaid: 0 })).toMatchObject({
      paymentRecorded: false,
      outstanding: 0
    });
  });

  it('reads the payment form', () => {
    expect(resolvePayment({ method: 'mpesa', amount: '' }, 5000)).toMatchObject({ paidVia: 'mpesa', amountPaid: 5000 });
    expect(resolvePayment({ method: 'credit', amount: '900' }, 5000)).toMatchObject({ paidVia: 'cash', amountPaid: 0 });
    expect(resolvePayment({ method: 'cash', amount: '5001' }, 5000).error).toContain('more than the total');
  });
});

describe('purchase receipt', () => {
  const receipt = buildPurchaseReceipt({
    purchase: PURCHASE, items: ITEMS, supplier: SUPPLIER, products: PRODUCTS, productUnits: RICE_UNITS, units: UNITS
  });

  it('shows packaging, buying price and actual cost per unit', () => {
    expect(receipt.lines[0]).toMatchObject({
      name: 'Rice · Kyela',
      quantity: '2 bag',
      stockQuantity: '100 kg',
      packaging: '1 bag = 50 kg',
      buyingPrice: 'TZS 120,000 / bag',
      actualPerPack: 'TZS 126,000 / bag',
      actualPerStockUnit: 'TZS 2,520 / kg'
    });
    expect(receipt.lines[1]).toMatchObject({ quantity: '60 pc', stockQuantity: null, packaging: null });
    expect(receipt.recordedBy).toBe('Neema');
  });

  it('lists every total', () => {
    const rows = Object.fromEntries(receiptTotals(receipt).map((row) => [row.label, row.value]));
    expect(rows).toEqual({
      'Subtotal (goods)': 'TZS 300,000',
      Transport: 'TZS 20,000',
      'Other expenses': 'TZS 5,000',
      Discount: '-TZS 10,000',
      'Grand total': 'TZS 315,000',
      'Amount paid (M-Pesa)': 'TZS 200,000',
      'Outstanding balance': 'TZS 115,000'
    });
  });

  it('creates a PDF', async () => {
    const pdf = await purchaseReceiptPdf(receipt);
    expect(Buffer.from(pdf.output('arraybuffer')).subarray(0, 5).toString()).toBe('%PDF-');
    expect(receiptFileName(receipt)).toBe('purchase-INV-77-2026-12-10.pdf');
  });
});

describe('purchase reporting', () => {
  it('tracks how the buying cost moved, ignoring voided purchases', () => {
    const buy = (id: string, date: string, total: number, status: Purchase['status'] = 'received') => ({
      item: { ...ITEMS[0]!, id: `i-${id}`, purchaseId: id, qtyBase: 50_000, actualLineTotal: total },
      purchase: { ...PURCHASE, id, status, purchasedAt: `${date}T09:00:00.000Z` }
    });
    const rows = [
      buy('a', '2026-10-01', 100_000),
      buy('b', '2026-11-01', 500_000, 'voided'),
      buy('c', '2026-12-01', 110_000)
    ];
    const history = buyingCostHistory(rows.map((r) => r.item), rows.map((r) => r.purchase), 1000);
    expect(history.map((row) => [row.purchase.id, row.unitCost, row.change])).toEqual([
      ['c', 2200, 10],
      ['b', 10_000, null],
      ['a', 2000, null]
    ]);
  });

  const snapshot: ReportSnapshot = {
    sales: [], saleItems: [], payments: [], expenses: [], users: [], customers: [], categories: [],
    products: [PRODUCTS[0]!],
    movements: [{ id: 'm', productId: 'rice', movementType: 'purchase', qtyBase: 100_000, createdAt: PURCHASE.purchasedAt }],
    purchases: [PURCHASE, { ...PURCHASE, id: 'p2', reference: null, amountPaid: 315_000 }, { ...PURCHASE, id: 'p3', status: 'voided' }],
    purchaseItems: ITEMS, suppliers: [SUPPLIER], units: UNITS, productUnits: RICE_UNITS
  };

  it('groups purchases by supplier with what is still owed', () => {
    const report = purchaseReport(snapshot, { from: new Date('2026-12-01'), to: new Date('2026-12-31') });
    expect(report).toMatchObject({ purchaseCount: 2, landedCost: 630_000, discount: 20_000, outstanding: 115_000 });
    expect(report.bySupplier).toHaveLength(1);
    expect(report.bySupplier[0]).toMatchObject({ supplier: 'Mbeya Millers', purchases: 2, amountPaid: 515_000 });
    expect(report.bySupplier[0]!.history).toHaveLength(2);
  });

  it('values stock with the exact cost and the kilogram price', () => {
    expect(stockValuation(snapshot).products[0]).toMatchObject({
      stockQty: 100, unitSymbol: 'kg', costPerUnit: 2450, stockValue: 245_000, retailValue: 320_000
    });
  });
});
