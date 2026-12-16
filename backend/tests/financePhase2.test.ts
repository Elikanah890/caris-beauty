import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { db } from '../src/db';

const OWNER_DEVICE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PIECE = '00000000-0000-4000-8000-000000000001';

async function setupOwner() {
  const res = await request(app).post('/api/v1/auth/setup').send({
    businessName: 'Finance Test Shop',
    name: 'Finance Owner',
    email: 'finance-owner@example.test',
    password: 'OwnerPass123',
    deviceId: OWNER_DEVICE,
    deviceName: 'Owner Phone',
    receiptPrefix: 'FIN'
  });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken as string };
}

describe('phase 2 finance', () => {
  it('calculates true net profit, balances and purchase voiding', async () => {
    const { token } = await setupOwner();
    const auth = { Authorization: `Bearer ${token}` };

    const productRes = await request(app).post('/api/v1/products').set(auth).send({
      name: 'Finance Sugar',
      segment: 'Food',
      variant: '1kg',
      baseUnitId: PIECE,
      costPerBase: 500,
      pricePerBase: 1000
    });
    expect(productRes.status).toBe(201);
    const productId = productRes.body.product.id as string;

    const purchaseRes = await request(app).post('/api/v1/purchases').set(auth).send({
      reference: 'FIN-1',
      transportCost: 300,
      loadingCost: 100,
      otherCost: 100,
      paidVia: 'cash',
      amountPaid: 5500,
      items: [{ productId, unitId: PIECE, qty: 10, costPerUnit: 500 }]
    });
    expect(purchaseRes.status).toBe(201);
    expect(purchaseRes.body.purchase.landedCost).toBe(5500);
    expect(purchaseRes.body.purchase.paidVia).toBe('cash');
    expect(Number(purchaseRes.body.purchase.amountPaid)).toBe(5500);
    const purchaseId = purchaseRes.body.purchase.id as string;

    const saleRes = await request(app).post('/api/v1/sales').set(auth).send({
      items: [{ productId, unitId: PIECE, qty: 2 }],
      payments: [{ tender: 'cash', amount: 2000 }]
    });
    expect(saleRes.status).toBe(201);

    const adjustRes = await request(app).post('/api/v1/stock/adjust').set(auth).send({
      productId,
      qtyBase: -1,
      reason: 'damaged'
    });
    expect(adjustRes.status).toBe(201);

    const expenseRes = await request(app).post('/api/v1/expenses').set(auth).send({
      category: 'Transport',
      description: 'Boda',
      amount: 300,
      paidVia: 'cash'
    });
    expect(expenseRes.status).toBe(201);

    const summaryRes = await request(app)
      .get('/api/v1/reports/summary?period=today')
      .set(auth);
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.summary.sales).toBe(2000);
    expect(summaryRes.body.summary.cogs).toBe(1100);
    expect(summaryRes.body.summary.grossProfit).toBe(900);
    expect(summaryRes.body.summary.expenses).toBe(300);
    expect(summaryRes.body.summary.inventoryLosses).toBe(550);
    expect(summaryRes.body.summary.netProfit).toBe(50);

    const balancesRes = await request(app).get('/api/v1/reports/balances').set(auth);
    expect(balancesRes.status).toBe(200);
    const cash = balancesRes.body.accounts.find(
      (row: { account: string }) => row.account === 'cash'
    );
    expect(cash.inflows).toBe(2000);
    expect(cash.expenseOutflows).toBe(300);
    expect(cash.purchaseOutflows).toBe(5500);
    expect(cash.net).toBe(-3800);

    // Purchase with sold stock cannot be voided.
    const blockedVoid = await request(app)
      .post(`/api/v1/purchases/${purchaseId}/void`)
      .set(auth);
    expect(blockedVoid.status).toBe(409);

    // Unsold purchase can be voided; stock, batches and balances reverse.
    const secondProductRes = await request(app).post('/api/v1/products').set(auth).send({
      name: 'Void Soap',
      baseUnitId: PIECE,
      costPerBase: 250,
      pricePerBase: 600
    });
    expect(secondProductRes.status).toBe(201);
    const secondProductId = secondProductRes.body.product.id as string;

    const secondPurchase = await request(app).post('/api/v1/purchases').set(auth).send({
      reference: 'FIN-2',
      paidVia: 'mpesa',
      amountPaid: 1000,
      items: [{ productId: secondProductId, unitId: PIECE, qty: 4, costPerUnit: 250 }]
    });
    expect(secondPurchase.status).toBe(201);
    const secondPurchaseId = secondPurchase.body.purchase.id as string;

    const voidRes = await request(app)
      .post(`/api/v1/purchases/${secondPurchaseId}/void`)
      .set(auth);
    expect(voidRes.status).toBe(200);
    expect(voidRes.body.purchase.status).toBe('voided');

    const secondProduct = await request(app)
      .get(`/api/v1/products/${secondProductId}`)
      .set(auth);
    expect(secondProduct.status).toBe(200);
    expect(Number(secondProduct.body.product.stockBase)).toBe(0);

    const batches = await request(app)
      .get(`/api/v1/products/${secondProductId}/batches`)
      .set(auth);
    expect(Number(batches.body.batches[0].qtyRemainingBase)).toBe(0);

    const purchasesReport = await request(app)
      .get('/api/v1/reports/purchases?period=today')
      .set(auth);
    expect(purchasesReport.body.purchases.purchaseCount).toBe(1);
    expect(purchasesReport.body.purchases.goodsCost).toBe(5000);

    const balancesAfterVoid = await request(app).get('/api/v1/reports/balances').set(auth);
    const mpesa = balancesAfterVoid.body.accounts.find(
      (row: { account: string }) => row.account === 'mpesa'
    );
    expect(mpesa.outflows).toBe(0);

    const voidMovement = await db('stock_movements')
      .where({ movement_type: 'purchase_void', reference_id: secondPurchaseId })
      .first();
    expect(voidMovement).toBeTruthy();
    expect(Number(voidMovement.qty_base)).toBe(-4);

    const audits = await request(app).get('/api/v1/audit').set(auth);
    const actions = audits.body.audit.map((row: { action: string }) => row.action);
    expect(actions).toContain('purchase.voided');
  });
});
