import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';

const OWNER_DEVICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EMPLOYEE_DEVICE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PIECE = '00000000-0000-4000-8000-000000000001';

async function setupOwner() {
  const res = await request(app).post('/api/v1/auth/setup').send({
    businessName: 'Features Duka',
    name: 'Features Owner',
    email: 'features-owner@example.test',
    password: 'OwnerPass123',
    deviceId: OWNER_DEVICE,
    deviceName: 'Owner Phone',
    receiptPrefix: 'FEA'
  });
  expect(res.status).toBe(201);
  return {
    token: res.body.accessToken as string,
    ownerId: res.body.user.id as string
  };
}

describe('price correction, debt correction and assistant foundation', () => {
  it('keeps financial history accurate and enforces permissions', async () => {
    const { token } = await setupOwner();
    const auth = { Authorization: `Bearer ${token}` };

    const productRes = await request(app).post('/api/v1/products').set(auth).send({
      name: 'Feature Lipstick',
      baseUnitId: PIECE,
      costPerBase: 500,
      pricePerBase: 1000
    });
    expect(productRes.status).toBe(201);
    const productId = productRes.body.product.id as string;

    const purchaseRes = await request(app).post('/api/v1/purchases').set(auth).send({
      supplierId: null,
      items: [{ productId, unitId: PIECE, qty: 10, costPerUnit: 500 }]
    });
    expect(purchaseRes.status).toBe(201);

    const customerRes = await request(app).post('/api/v1/customers').set(auth).send({
      name: 'Feature Customer',
      phone: '0712345678'
    });
    expect(customerRes.status).toBe(201);
    const customerId = customerRes.body.customer.id as string;

    const saleRes = await request(app).post('/api/v1/sales').set(auth).send({
      customerId,
      items: [{ productId, unitId: PIECE, qty: 1 }],
      payments: [{ tender: 'credit', amount: 1000 }]
    });
    expect(saleRes.status).toBe(201);
    const saleId = saleRes.body.sale.id as string;
    expect(saleRes.body.sale.total).toBe(1000);

    const priceRes = await request(app)
      .patch(`/api/v1/products/${productId}/prices`)
      .set(auth)
      .send({ pricePerBase: 1200, costPerBase: 600, reason: 'Supplier price correction' });
    expect(priceRes.status).toBe(200);
    expect(priceRes.body.product.pricePerBase).toBe(1200);
    expect(priceRes.body.product.costPerBase).toBe(600);

    const historyRes = await request(app)
      .get(`/api/v1/products/${productId}/price-history`)
      .set(auth);
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.history).toHaveLength(2);
    const sellingEntry = historyRes.body.history.find(
      (entry: { priceType: string }) => entry.priceType === 'selling'
    );
    expect(sellingEntry.oldPrice).toBe(1000);
    expect(sellingEntry.newPrice).toBe(1200);
    expect(sellingEntry.reason).toBe('Supplier price correction');
    expect(sellingEntry.userName).toBe('Features Owner');

    const saleAfterPriceChange = await request(app).get(`/api/v1/sales/${saleId}`).set(auth);
    expect(saleAfterPriceChange.status).toBe(200);
    expect(saleAfterPriceChange.body.sale.total).toBe(1000);
    expect(saleAfterPriceChange.body.sale.items[0].pricePerUnit).toBe(1000);
    expect(saleAfterPriceChange.body.sale.items[0].lineTotal).toBe(1000);

    const employeeRes = await request(app).post('/api/v1/users').set(auth).send({
      name: 'Feature Employee',
      email: 'features-employee@example.test',
      permissions: { 'sales.make': true, 'stock.view': true }
    });
    expect(employeeRes.status).toBe(201);
    const employeeLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'features-employee@example.test',
      password: employeeRes.body.tempPassword,
      deviceId: EMPLOYEE_DEVICE
    });
    expect(employeeLogin.status).toBe(200);
    const employeeAuth = {
      Authorization: `Bearer ${employeeLogin.body.accessToken as string}`
    };

    const forbiddenPrice = await request(app)
      .patch(`/api/v1/products/${productId}/prices`)
      .set(employeeAuth)
      .send({ pricePerBase: 9999, reason: 'not allowed' });
    expect(forbiddenPrice.status).toBe(403);

    const debtsBefore = await request(app)
      .get(`/api/v1/customers/${customerId}/debts`)
      .set(auth);
    expect(debtsBefore.status).toBe(200);
    expect(debtsBefore.body.outstanding).toBe(1000);
    expect(debtsBefore.body.entries).toHaveLength(1);
    const paymentId = debtsBefore.body.entries[0].id as string;

    const forbiddenDebt = await request(app)
      .get(`/api/v1/customers/${customerId}/debts`)
      .set(employeeAuth);
    expect(forbiddenDebt.status).toBe(403);

    const debtsAnswerWithDebt = await request(app)
      .post('/api/v1/assistant/ask')
      .set(auth)
      .send({ question: 'Which customers have outstanding debts?' });
    expect(debtsAnswerWithDebt.status).toBe(200);
    expect(debtsAnswerWithDebt.body.intent).toBe('debts');
    expect(debtsAnswerWithDebt.body.answer).toContain('Feature Customer');

    const correctTender = await request(app)
      .post(`/api/v1/customers/${customerId}/debts/${paymentId}/correct`)
      .set(auth)
      .send({ action: 'change_tender', tender: 'cash', reason: 'Customer paid cash at the till' });
    expect(correctTender.status).toBe(200);
    expect(correctTender.body.outstanding).toBe(0);
    expect(correctTender.body.payment.tender).toBe('cash');

    const customersAfter = await request(app).get('/api/v1/customers').set(auth);
    expect(customersAfter.body.customers[0].creditOwed).toBe(0);

    const reportsAfterChange = await request(app)
      .get('/api/v1/reports/summary?period=today')
      .set(auth);
    expect(reportsAfterChange.body.summary.sales).toBe(1000);

    const secondSale = await request(app).post('/api/v1/sales').set(auth).send({
      customerId,
      items: [{ productId, unitId: PIECE, qty: 1 }],
      payments: [{ tender: 'credit', amount: 1200 }]
    });
    expect(secondSale.status).toBe(201);

    const debtsSecond = await request(app)
      .get(`/api/v1/customers/${customerId}/debts`)
      .set(auth);
    const openEntry = debtsSecond.body.entries.find(
      (entry: { tender: string; isReversed: boolean }) =>
        entry.tender === 'credit' && !entry.isReversed
    );
    expect(openEntry).toBeTruthy();

    const cancelDebt = await request(app)
      .post(`/api/v1/customers/${customerId}/debts/${openEntry.id}/correct`)
      .set(auth)
      .send({ action: 'void', reason: 'Duplicate credit entry — customer paid before' });
    expect(cancelDebt.status).toBe(200);
    expect(cancelDebt.body.outstanding).toBe(0);
    expect(cancelDebt.body.payment.isReversed).toBe(true);

    const auditRes = await request(app).get('/api/v1/audit').set(auth);
    expect(auditRes.status).toBe(200);
    const actions = auditRes.body.audit.map((row: { action: string }) => row.action);
    expect(actions).toContain('product.prices_updated');
    expect(actions).toContain('debt.corrected');
    expect(actions).toContain('debt.voided');

    const salesAnswer = await request(app)
      .post('/api/v1/assistant/ask')
      .set(auth)
      .send({ question: 'How much did we sell today?' });
    expect(salesAnswer.status).toBe(200);
    expect(salesAnswer.body.answer).toContain('Sales for today');

    const debtsAnswer = await request(app)
      .post('/api/v1/assistant/ask')
      .set(auth)
      .send({ question: 'Which customers have outstanding debts?' });
    expect(debtsAnswer.status).toBe(200);
    expect(debtsAnswer.body.intent).toBe('debts');

    const unknownAnswer = await request(app)
      .post('/api/v1/assistant/ask')
      .set(auth)
      .send({ question: 'Tell me a joke' });
    expect(unknownAnswer.status).toBe(200);
    expect(unknownAnswer.body.intent).toBe('unknown');

    const forbiddenAssistant = await request(app)
      .post('/api/v1/assistant/ask')
      .set(employeeAuth)
      .send({ question: 'How much did we sell today?' });
    expect(forbiddenAssistant.status).toBe(403);

    const invalidAssistant = await request(app)
      .post('/api/v1/assistant/ask')
      .set(auth)
      .send({ question: '' });
    expect(invalidAssistant.status).toBe(400);
  });
});
