import { describe, expect, it } from 'vitest';
import { lossReport, productProfit, purchaseReport, stockValuation } from './reports';
import type { Payment, Product, Purchase, Sale, SaleItem, StockMovement } from './types';

const NOW = new Date('2026-10-24T12:00:00+03:00');
const range = {
  from: new Date('2026-10-24T00:00:00+03:00'),
  to: new Date('2026-10-25T00:00:00+03:00')
};

const sale: Sale = {
  id: 'sale-1',
  receiptNo: 'GRO-000001',
  deviceId: 'dev',
  userId: 'owner',
  customerId: null,
  subtotal: 2000,
  discount: 0,
  total: 2000,
  status: 'completed',
  soldAt: '2026-10-24T09:00:00+03:00',
  items: [],
  payments: []
};
const item: SaleItem = {
  id: 'item-1',
  saleId: 'sale-1',
  productId: 'p1',
  productName: 'Rice',
  unitId: 'pc',
  unitSymbol: 'pc',
  qty: 2,
  qtyBase: 2,
  factor: 1,
  pricePerUnit: 1000,
  pricePerBase: 1000,
  costPerBase: 550,
  lineTotal: 2000,
  profit: 900
};
const payment: Payment = {
  id: 'pay-1',
  saleId: 'sale-1',
  tender: 'cash',
  amount: 2000,
  isReversed: false
};
const product: Product = {
  id: 'p1',
  name: 'Rice',
  baseUnitId: 'pc',
  costPerBase: 550,
  pricePerBase: 1000,
  reorderLevelBase: 2,
  isActive: true
};
const purchaseMovement: StockMovement = {
  id: 'm0',
  productId: 'p1',
  movementType: 'purchase',
  qtyBase: 10,
  unitCost: 550,
  createdAt: '2026-10-24T08:00:00+03:00'
};
const movement: StockMovement = {
  id: 'm1',
  productId: 'p1',
  movementType: 'adjustment',
  qtyBase: -1,
  unitCost: 550,
  reason: 'damaged',
  createdAt: '2026-10-24T10:00:00+03:00'
};
const purchase: Purchase = {
  id: 'purchase-1',
  supplierId: null,
  deviceId: null,
  reference: 'INV-1',
  totalCost: 5000,
  transportCost: 300,
  loadingCost: 100,
  otherCost: 100,
  extraCostTotal: 500,
  landedCost: 5500,
  status: 'received',
  purchasedAt: '2026-10-24T08:00:00+03:00',
  items: []
};

const snapshot = {
  sales: [sale],
  saleItems: [item],
  payments: [payment],
  expenses: [],
  products: [product],
  movements: [purchaseMovement, movement],
  users: [],
  customers: [],
  categories: [],
  purchases: [purchase],
  purchaseItems: []
};

describe('advanced grocery reports', () => {
  it('calculates product profit with landed cost', () => {
    expect(productProfit(snapshot, range)).toEqual([
      {
        productId: 'p1',
        productName: 'Rice',
        qtyBase: 2,
        revenue: 2000,
        cogs: 1100,
        profit: 900,
        saleCount: 1
      }
    ]);
  });

  it('calculates stock valuation and potential profit', () => {
    const valuation = stockValuation(snapshot);
    expect(valuation.totals.stockValue).toBe(4950);
    expect(valuation.totals.retailValue).toBe(9000);
    expect(valuation.totals.potentialProfit).toBe(4050);
    expect(valuation.products[0]?.stockBase).toBe(9);
  });

  it('sums purchase goods, transport, loading and other costs', () => {
    const report = purchaseReport(snapshot, range);
    expect(report.goodsCost).toBe(5000);
    expect(report.extraCostTotal).toBe(500);
    expect(report.landedCost).toBe(5500);
  });

  it('captures damaged stock losses', () => {
    const losses = lossReport(snapshot, range);
    expect(losses.totalLossValue).toBe(550);
    expect(losses.byReason[0]?.reason).toBe('damaged');
  });
});
