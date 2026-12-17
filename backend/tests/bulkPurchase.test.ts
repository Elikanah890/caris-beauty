import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { app } from '../src/app';
import { db } from '../src/db';
import { allocateLandedCosts } from '../src/lib/money';

const DEVICE = '99999999-9999-4999-8999-999999999999';
const PIECE = '00000000-0000-4000-8000-000000000001';
const GRAM = '00000000-0000-4000-8000-000000000002';
const KILOGRAM = '00000000-0000-4000-8000-000000000004';
const CARTON = '00000000-0000-4000-8000-000000000011';
const BAG = '00000000-0000-4000-8000-000000000016';

let auth: Record<string, string>;
let riceId: string;
let soapId: string;
let supplierId: string;

const stockOf = async (id: string) =>
  Number((await request(app).get(`/api/v1/products/${id}/stock`).set(auth)).body.stockBase);
const costOf = async (id: string) => (await db('products').where({ id }).first()).cost_per_base as number;

describe('bulk purchasing with packaging', () => {
  beforeAll(async () => {
    const setup = await request(app).post('/api/v1/auth/setup').send({
      businessName: 'Bulk Grocery',
      name: 'Owner',
      email: 'bulk@grocery.test',
      password: 'OwnerPass123',
      deviceId: DEVICE,
      receiptPrefix: 'BLK'
    });
    auth = { Authorization: `Bearer ${setup.body.accessToken as string}` };
    const rice = await request(app).post('/api/v1/products').set(auth).send({
      name: 'Rice', segment: 'Grains', variant: 'Kyela', baseUnitId: GRAM, costPerBase: 0, pricePerBase: 3,
      units: [
        { unitId: KILOGRAM, factor: 1000, priceOverride: 3000 },
        { unitId: BAG, factor: 50_000, priceOverride: 145_000 }
      ]
    });
    riceId = rice.body.product.id;
    const soap = await request(app).post('/api/v1/products').set(auth).send({
      name: 'Soap', baseUnitId: PIECE, costPerBase: 0, pricePerBase: 700,
      units: [{ unitId: CARTON, factor: 24 }]
    });
    soapId = soap.body.product.id;
    supplierId = (await request(app).post('/api/v1/suppliers').set(auth).send({ name: 'Mbeya Millers' })).body
      .supplier.id;
  });

  it('receives several products in bags and cartons with transport, discount and a balance', async () => {
    const res = await request(app).post('/api/v1/purchases').set(auth).send({
      supplierId,
      reference: 'INV-77',
      transportCost: 10_000,
      discount: 4_000,
      paidVia: 'mpesa',
      amountPaid: 200_000,
      items: [
        { productId: riceId, unitId: BAG, qty: 2, costPerUnit: 120_000 },
        { productId: soapId, unitId: CARTON, qty: 5, costPerUnit: 12_000 }
      ]
    });
    expect(res.status).toBe(201);
    const { purchase } = res.body;
    expect(purchase.totalCost).toBe(300_000);
    expect(purchase.discount).toBe(4_000);
    expect(purchase.landedCost).toBe(306_000);
    expect(purchase.amountPaid).toBe(200_000);
    expect(purchase.items.map((i: { productName: string }) => i.productName)).toEqual(['Rice', 'Soap']);
    expect(purchase.items.map((i: { actualLineTotal: number }) => i.actualLineTotal)).toEqual([244_800, 61_200]);

    // 2 bags = 100 kg, 5 cartons = 120 pieces, through stock movements.
    expect(await stockOf(riceId)).toBe(100_000);
    expect(await stockOf(soapId)).toBe(120);
    expect(await db('stock_movements').where({ reference_id: purchase.id, movement_type: 'purchase' })).toHaveLength(2);

    // 244,800 / 100,000 g. Rounding to whole shillings would have stored 2.
    expect(await costOf(riceId)).toBe(2.448);
    expect(await costOf(soapId)).toBe(510);

    const report = (await request(app).get('/api/v1/reports/purchases?period=today').set(auth)).body.purchases;
    expect(report.landedCost).toBe(306_000);
    expect(report.bySupplier[0]).toMatchObject({
      supplier: 'Mbeya Millers', purchases: 1, landedCost: 306_000, amountPaid: 200_000, outstanding: 106_000
    });
    const health = (await request(app).get('/api/v1/reports/health').set(auth)).body;
    expect(health.criticalCount).toBe(0);
  });

  it('reports exact profit when a bag is sold', async () => {
    await request(app).post('/api/v1/sales').set(auth).send({
      items: [{ productId: riceId, unitId: BAG, qty: 1 }],
      payments: [{ tender: 'cash', amount: 145_000 }]
    });
    const { summary } = (await request(app).get('/api/v1/reports/summary?period=today').set(auth)).body;
    expect(summary.cogs).toBe(122_400);
    expect(summary.grossProfit).toBe(22_600);

    const valuation = (await request(app).get('/api/v1/reports/stock-valuation').set(auth)).body;
    const rice = valuation.products.find((p: { id: string }) => p.id === riceId);
    expect(rice.stockValue).toBe(122_400);
    expect(rice.retailValue).toBe(150_000);
  });

  it('gives an offline purchase the same result and delivers its items to other devices', async () => {
    const purchaseId = randomUUID();
    const before = await stockOf(soapId);
    const lastPull = new Date().toISOString();
    const res = await request(app).post('/api/v1/sync/push').set(auth).send({
      batch: [{
        id: randomUUID(), entity: 'purchases', op: 'create',
        payload: {
          id: purchaseId, supplierId, deviceId: DEVICE,
          // Recorded offline three hours before it reached the server.
          purchasedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
          discount: 1_000, transportCost: 2_000, paidVia: 'cash', amountPaid: 0,
          items: [{
            id: randomUUID(), productId: soapId, unitId: CARTON, qty: 2, qtyBase: 48,
            costPerBase: 500, costPerUnit: 12_000, movementId: randomUUID()
          }]
        }
      }]
    });
    expect(res.body.results[0]).toMatchObject({ status: 'ok' });
    expect(await stockOf(soapId)).toBe(before + 48);
    const detail = (await request(app).get(`/api/v1/purchases/${purchaseId}`).set(auth)).body.purchase;
    expect(detail.landedCost).toBe(25_000);
    expect(detail.items[0].actualLineTotal).toBe(25_000);

    const pulled = (await request(app).post('/api/v1/sync/pull').set(auth).send({ since: lastPull })).body;
    expect(pulled.tables.purchase_items.some((i: { purchaseId: string }) => i.purchaseId === purchaseId)).toBe(true);
  });

  it('creates a product with its first stock bought in bags', async () => {
    const res = await request(app).post('/api/v1/products/with-stock').set(auth).send({
      product: {
        name: 'Sugar', baseUnitId: GRAM, pricePerBase: 3,
        units: [{ unitId: KILOGRAM, factor: 1000 }, { unitId: BAG, factor: 50_000 }]
      },
      initialStock: { quantity: 3, unitId: BAG, costPerUnit: 130_000, paidVia: 'cash', amountPaid: 100_000 }
    });
    expect(res.status).toBe(201);
    const id = res.body.product.id as string;
    expect(await stockOf(id)).toBe(150_000);
    expect(await costOf(id)).toBe(2.6);
    expect(res.body.purchase).toMatchObject({ totalCost: 390_000, amountPaid: 100_000, paidVia: 'cash' });

    const missingPack = await request(app).post('/api/v1/products/with-stock').set(auth).send({
      product: { name: 'Salt', baseUnitId: GRAM, pricePerBase: 1 },
      initialStock: { quantity: 1, unitId: BAG, costPerUnit: 1000 }
    });
    expect(missingPack.status).toBe(400);
  });

  it('keeps unit ids when packaging is edited and tells devices about removed units', async () => {
    const before = await db('product_units').where({ product_id: riceId });
    const bagBefore = before.find((u) => u.unit_id === BAG)!;
    const kgBefore = before.find((u) => u.unit_id === KILOGRAM)!;
    const since = new Date(Date.now() - 1000).toISOString();

    const res = await request(app).patch(`/api/v1/products/${riceId}`).set(auth).send({
      segment: 'Cereals', variant: 'Mbeya',
      units: [{ unitId: KILOGRAM, factor: 1000, priceOverride: 3100 }]
    });
    expect(res.status).toBe(200);
    const after = await db('product_units').where({ product_id: riceId });
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: kgBefore.id, price_override: 3100 });

    const pulled = (await request(app).post('/api/v1/sync/pull').set(auth).send({ since })).body;
    expect(pulled.deletions.productUnits.map((d: { id: string }) => d.id)).toEqual([bagBefore.id]);
    expect(pulled.deletions.products).toEqual([]);
  });

  it('saves a fractional cost correction without a reason', async () => {
    const res = await request(app)
      .patch(`/api/v1/products/${riceId}/prices`)
      .set(auth)
      .send({ costPerBase: 2.5505, reason: null });
    expect(res.status).toBe(200);
    expect(res.body.product.costPerBase).toBe(2.5505);
  });
});

describe('allocateLandedCosts', () => {
  it('always adds up to goods + extra costs − discount and never goes negative', () => {
    const cases: Array<[number[], number, number]> = [
      [[100, 100, 100], 100, 50],
      [[1, 1, 1], 2, 5],
      [[0, 0], 101, 0],
      [[333, 777, 1], 10_001, 11_000],
      [[240_000, 60_000], 10_000, 4_000]
    ];
    for (const [lines, extra, discount] of cases) {
      const rows = allocateLandedCosts(lines, extra, discount);
      const goods = lines.reduce((a, b) => a + b, 0);
      expect(rows.reduce((a, r) => a + r.actualLineTotal, 0)).toBe(goods + extra - discount);
      expect(rows.reduce((a, r) => a + r.allocatedExtraCost, 0)).toBe(extra);
      expect(Math.min(...rows.map((r) => r.actualLineTotal))).toBeGreaterThanOrEqual(0);
    }
  });
});
