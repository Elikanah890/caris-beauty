import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { db } from '../src/db';

const OWNER_DEVICE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const EMPLOYEE_DEVICE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PIECE = '00000000-0000-4000-8000-000000000001';

async function setupOwner() {
  const res = await request(app).post('/api/v1/auth/setup').send({
    businessName: 'Grocery Test Shop',
    name: 'Grocery Owner',
    email: 'grocery-owner@example.test',
    password: 'OwnerPass123',
    deviceId: OWNER_DEVICE,
    deviceName: 'Owner Phone',
    receiptPrefix: 'GRO'
  });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken as string };
}

describe('advanced grocery management', () => {
  it('tracks landed costs, batches, advanced reports, alerts and AI settings', async () => {
    const { token } = await setupOwner();
    const auth = { Authorization: `Bearer ${token}` };

    const productRes = await request(app).post('/api/v1/products').set(auth).send({
      name: 'Grocery Rice',
      sku: 'RICE-1',
      segment: 'Food',
      variant: '1kg',
      baseUnitId: PIECE,
      costPerBase: 500,
      pricePerBase: 1000
    });
    expect(productRes.status).toBe(201);
    const productId = productRes.body.product.id as string;
    expect(productRes.body.product.segment).toBe('Food');
    expect(productRes.body.product.variant).toBe('1kg');

    const purchaseRes = await request(app).post('/api/v1/purchases').set(auth).send({
      supplierId: null,
      reference: 'INV-100',
      transportCost: 300,
      loadingCost: 100,
      otherCost: 100,
      items: [{ productId, unitId: PIECE, qty: 10, costPerUnit: 500 }]
    });
    expect(purchaseRes.status).toBe(201);
    expect(purchaseRes.body.purchase.totalCost).toBe(5000);
    expect(purchaseRes.body.purchase.extraCostTotal).toBe(500);
    expect(purchaseRes.body.purchase.landedCost).toBe(5500);
    expect(purchaseRes.body.purchase.items[0].allocatedExtraCost).toBe(500);
    expect(purchaseRes.body.purchase.items[0].actualCostPerBase).toBe(550);
    expect(purchaseRes.body.purchase.items[0].actualLineTotal).toBe(5500);

    const productAfterPurchase = await request(app).get(`/api/v1/products/${productId}`).set(auth);
    expect(productAfterPurchase.status).toBe(200);
    expect(Number(productAfterPurchase.body.product.costPerBase)).toBe(550);

    const batchesBeforeSale = await request(app)
      .get(`/api/v1/products/${productId}/batches`)
      .set(auth);
    expect(batchesBeforeSale.status).toBe(200);
    expect(batchesBeforeSale.body.batches).toHaveLength(1);
    expect(Number(batchesBeforeSale.body.batches[0].qtyRemainingBase)).toBe(10);
    expect(Number(batchesBeforeSale.body.batches[0].unitCost)).toBe(550);

    const saleRes = await request(app).post('/api/v1/sales').set(auth).send({
      items: [{ productId, unitId: PIECE, qty: 2 }],
      payments: [{ tender: 'cash', amount: 2000 }]
    });
    expect(saleRes.status).toBe(201);
    const saleId = saleRes.body.sale.id as string;

    const batchesAfterSale = await request(app)
      .get(`/api/v1/products/${productId}/batches`)
      .set(auth);
    expect(Number(batchesAfterSale.body.batches[0].qtyRemainingBase)).toBe(8);

    const profitRes = await request(app)
      .get('/api/v1/reports/product-profit?period=today')
      .set(auth);
    expect(profitRes.status).toBe(200);
    const profitRow = profitRes.body.products.find(
      (row: { productId: string }) => row.productId === productId
    );
    expect(Number(profitRow.revenue)).toBe(2000);
    expect(Number(profitRow.cogs)).toBe(1100);
    expect(Number(profitRow.profit)).toBe(900);

    const valuationRes = await request(app).get('/api/v1/reports/stock-valuation').set(auth);
    expect(valuationRes.status).toBe(200);
    expect(Number(valuationRes.body.totals.stockValue)).toBe(4400);
    expect(Number(valuationRes.body.totals.retailValue)).toBe(8000);
    expect(Number(valuationRes.body.totals.potentialProfit)).toBe(3600);

    const purchasesReport = await request(app)
      .get('/api/v1/reports/purchases?period=today')
      .set(auth);
    expect(purchasesReport.status).toBe(200);
    expect(Number(purchasesReport.body.purchases.goodsCost)).toBe(5000);
    expect(Number(purchasesReport.body.purchases.extraCostTotal)).toBe(500);
    expect(Number(purchasesReport.body.purchases.landedCost)).toBe(5500);

    const adjustRes = await request(app).post('/api/v1/stock/adjust').set(auth).send({
      productId,
      qtyBase: -1,
      reason: 'damaged',
      note: 'Damaged bag'
    });
    expect(adjustRes.status).toBe(201);

    const lossRes = await request(app).get('/api/v1/reports/losses?period=today').set(auth);
    expect(lossRes.status).toBe(200);
    expect(Number(lossRes.body.losses.totalLossValue)).toBe(550);
    expect(lossRes.body.losses.byReason[0].reason).toBe('damaged');

    const voidRes = await request(app).post(`/api/v1/sales/${saleId}/void`).set(auth);
    expect(voidRes.status).toBe(200);

    const batchesAfterVoid = await request(app)
      .get(`/api/v1/products/${productId}/batches`)
      .set(auth);
    expect(Number(batchesAfterVoid.body.batches[0].qtyRemainingBase)).toBe(10);

    // Create alerts: price below cost, expired and out of stock.
    const priceUpdate = await request(app)
      .patch(`/api/v1/products/${productId}/prices`)
      .set(auth)
      .send({ pricePerBase: 400, reason: 'test low price' });
    expect(priceUpdate.status).toBe(200);

    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const expiredRes = await request(app).post('/api/v1/products').set(auth).send({
      name: 'Expired Yoghurt',
      baseUnitId: PIECE,
      costPerBase: 300,
      pricePerBase: 500,
      reorderLevelBase: 2,
      expiryDate: yesterday
    });
    expect(expiredRes.status).toBe(201);

    const alertsRes = await request(app).get('/api/v1/monitoring/alerts').set(auth);
    expect(alertsRes.status).toBe(200);
    const alertTypes = alertsRes.body.alerts.map((alert: { type: string }) => alert.type);
    expect(alertTypes).toContain('price_below_cost');
    expect(alertTypes).toContain('expired_product');
    expect(alertTypes).toContain('out_of_stock');

    // AI provider settings: keys are stored encrypted and masked in responses.
    const aiBefore = await request(app).get('/api/v1/ai/settings').set(auth);
    expect(aiBefore.status).toBe(200);
    expect(aiBefore.body.settings.defaultProvider).toBe('grok');

    const secretKey = 'sk-test-secret-1234';
    const aiSave = await request(app).put('/api/v1/ai/settings').set(auth).send({
      defaultProvider: 'openai',
      defaultModel: 'gpt-4o-mini',
      fallbackEnabled: true,
      monthlyBudgetUsd: 5,
      providers: [
        { provider: 'openai', apiKey: secretKey, model: 'gpt-4o-mini', enabled: true }
      ]
    });
    expect(aiSave.status).toBe(200);
    expect(JSON.stringify(aiSave.body)).not.toContain(secretKey);
    const openai = aiSave.body.providers.find(
      (provider: { provider: string }) => provider.provider === 'openai'
    );
    expect(openai.configured).toBe(true);
    expect(openai.keyHint).toBe('••••1234');

    const stored = await db('ai_provider_configs').where({ provider: 'openai' }).first();
    expect(String(stored.api_key_encrypted)).not.toContain(secretKey);
    expect(String(stored.api_key_encrypted).split('.')).toHaveLength(3);

    const auditRes = await request(app).get('/api/v1/audit').set(auth);
    const actions = auditRes.body.audit.map((row: { action: string }) => row.action);
    expect(actions).toContain('ai.settings_updated');

    const clearKey = await request(app).put('/api/v1/ai/settings').set(auth).send({
      defaultProvider: 'grok',
      defaultModel: 'grok-3-mini',
      fallbackEnabled: true,
      monthlyBudgetUsd: 0,
      providers: [{ provider: 'openai', clearKey: true }]
    });
    expect(clearKey.status).toBe(200);
    const openaiCleared = clearKey.body.providers.find(
      (provider: { provider: string }) => provider.provider === 'openai'
    );
    expect(openaiCleared.configured).toBe(false);

    const assistantRes = await request(app)
      .post('/api/v1/assistant/ask')
      .set(auth)
      .send({ question: 'Generate a complete daily business report' });
    expect(assistantRes.status).toBe(200);
    expect(assistantRes.body.answer).toContain('Business report');

    // Employee permission checks
    const employeeRes = await request(app).post('/api/v1/users').set(auth).send({
      name: 'Grocery Employee',
      email: 'grocery-employee@example.test',
      permissions: { 'sales.make': true, 'stock.view': true }
    });
    expect(employeeRes.status).toBe(201);
    const employeeLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'grocery-employee@example.test',
      password: employeeRes.body.tempPassword,
      deviceId: EMPLOYEE_DEVICE
    });
    expect(employeeLogin.status).toBe(200);
    const employeeAuth = {
      Authorization: `Bearer ${employeeLogin.body.accessToken as string}`
    };

    expect(
      (await request(app).get('/api/v1/reports/stock-valuation').set(employeeAuth)).status
    ).toBe(403);
    expect(
      (await request(app).get('/api/v1/monitoring/alerts').set(employeeAuth)).status
    ).toBe(403);
    expect((await request(app).get('/api/v1/ai/settings').set(employeeAuth)).status).toBe(403);
  });
});
