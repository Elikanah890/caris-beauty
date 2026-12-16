import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { db } from '../src/db';

const OWNER_DEVICE = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const PIECE = '00000000-0000-4000-8000-000000000001';

async function setupOwner() {
  const res = await request(app).post('/api/v1/auth/setup').send({
    businessName: 'Returns Test Shop',
    name: 'Returns Owner',
    email: 'returns-owner@example.test',
    password: 'OwnerPass123',
    deviceId: OWNER_DEVICE,
    deviceName: 'Owner Phone',
    receiptPrefix: 'RET'
  });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken as string };
}

describe('phase 2 partial returns', () => {
  it('handles partial sale and purchase returns consistently', async () => {
    const { token } = await setupOwner();
    const auth = { Authorization: `Bearer ${token}` };

    const productRes = await request(app).post('/api/v1/products').set(auth).send({
      name: 'Return Rice',
      baseUnitId: PIECE,
      costPerBase: 500,
      pricePerBase: 1000
    });
    expect(productRes.status).toBe(201);
    const productId = productRes.body.product.id as string;

    const purchaseRes = await request(app).post('/api/v1/purchases').set(auth).send({
      reference: 'RET-1',
      transportCost: 300,
      loadingCost: 100,
      otherCost: 100,
      paidVia: 'cash',
      amountPaid: 5500,
      items: [{ productId, unitId: PIECE, qty: 10, costPerUnit: 500 }]
    });
    expect(purchaseRes.status).toBe(201);
    const purchaseId = purchaseRes.body.purchase.id as string;
    const purchaseItemId = purchaseRes.body.purchase.items[0].id as string;
    expect(purchaseRes.body.purchase.items[0].actualCostPerBase).toBe(550);

    const saleRes = await request(app).post('/api/v1/sales').set(auth).send({
      items: [{ productId, unitId: PIECE, qty: 4 }],
      payments: [{ tender: 'cash', amount: 4000 }]
    });
    expect(saleRes.status).toBe(201);
    const saleId = saleRes.body.sale.id as string;
    const saleItemId = saleRes.body.sale.items[0].id as string;

    const tooMany = await request(app)
      .post(`/api/v1/sales/${saleId}/returns`)
      .set(auth)
      .send({ saleItemId, qtyBase: 5 });
    expect(tooMany.status).toBe(409);

    const saleReturn = await request(app)
      .post(`/api/v1/sales/${saleId}/returns`)
      .set(auth)
      .send({ saleItemId, qtyBase: 1, restocked: true, refundVia: 'cash' });
    expect(saleReturn.status).toBe(201);
    expect(Number(saleReturn.body.return.refundAmount)).toBe(1000);
    expect(Number(saleReturn.body.return.costPerBase)).toBe(550);

    const afterSaleReturn = await request(app).get(`/api/v1/products/${productId}`).set(auth);
    expect(Number(afterSaleReturn.body.product.stockBase)).toBe(7);

    const summary = await request(app).get('/api/v1/reports/summary?period=today').set(auth);
    expect(summary.body.summary.grossSales).toBe(4000);
    expect(summary.body.summary.returnsTotal).toBe(1000);
    expect(summary.body.summary.sales).toBe(3000);
    expect(summary.body.summary.cogs).toBe(1650);
    expect(summary.body.summary.grossProfit).toBe(1350);
    expect(summary.body.summary.netProfit).toBe(1350);

    const profit = await request(app).get('/api/v1/reports/product-profit?period=today').set(auth);
    const productRow = profit.body.products.find(
      (row: { productId: string }) => row.productId === productId
    );
    expect(productRow.qtyBase).toBe(3);
    expect(productRow.revenue).toBe(3000);
    expect(productRow.cogs).toBe(1650);
    expect(productRow.profit).toBe(1350);

    const balances = await request(app).get('/api/v1/reports/balances').set(auth);
    const cash = balances.body.accounts.find((row: { account: string }) => row.account === 'cash');
    expect(cash.inflows).toBe(4000);
    expect(cash.purchaseOutflows).toBe(5500);
    expect(cash.refundOutflows).toBe(1000);
    expect(cash.net).toBe(-2500);

    const purchaseReturn = await request(app)
      .post(`/api/v1/purchases/${purchaseId}/returns`)
      .set(auth)
      .send({ purchaseItemId, qtyBase: 2, reason: 'Damaged from supplier' });
    expect(purchaseReturn.status).toBe(201);
    expect(Number(purchaseReturn.body.return.unitCost)).toBe(550);
    expect(Number(purchaseReturn.body.return.creditAmount)).toBe(1100);

    const afterPurchaseReturn = await request(app).get(`/api/v1/products/${productId}`).set(auth);
    expect(Number(afterPurchaseReturn.body.product.stockBase)).toBe(5);
    expect(Number(afterPurchaseReturn.body.product.costPerBase)).toBe(550);

    const batches = await request(app).get(`/api/v1/products/${productId}/batches`).set(auth);
    expect(Number(batches.body.batches[0].qtyRemainingBase)).toBe(5);

    const purchasesReport = await request(app)
      .get('/api/v1/reports/purchases?period=today')
      .set(auth);
    expect(purchasesReport.body.purchases.landedCost).toBe(5500);
    expect(purchasesReport.body.purchases.returnsTotal).toBe(1100);
    expect(purchasesReport.body.purchases.netLandedCost).toBe(4400);

    const health = await request(app).get('/api/v1/reports/health').set(auth);
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);

    const voided = await request(app).post(`/api/v1/sales/${saleId}/void`).set(auth);
    expect(voided.status).toBe(200);
    const afterVoid = await request(app).get(`/api/v1/products/${productId}`).set(auth);
    expect(Number(afterVoid.body.product.stockBase)).toBe(9);

    const auditRows = await db('audit_log').whereIn('action', [
      'sale.returned',
      'purchase.returned'
    ]);
    expect(auditRows.length).toBeGreaterThanOrEqual(2);
  });
});
