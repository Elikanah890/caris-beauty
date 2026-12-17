import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { app } from '../src/app';
import { db } from '../src/db';

const OWNER_DEVICE = '77777777-7777-4777-8777-777777777777';
const WORKER_DEVICE = '88888888-8888-4888-8888-888888888888';
const PIECE = '00000000-0000-4000-8000-000000000001';
const DOZEN = '00000000-0000-4000-8000-000000000006';

let owner: Record<string, string>;
let worker: Record<string, string>;
let productId: string;
let saleId: string;
let purchaseId: string;

async function push(auth: Record<string, string>, entity: string, op: string, payload: object) {
  const res = await request(app)
    .post('/api/v1/sync/push')
    .set(auth)
    .send({ batch: [{ id: randomUUID(), entity, op, payload }] });
  expect(res.status).toBe(200);
  return res.body.results[0] as { status: string; reason?: string };
}

const later = () => new Date(Date.now() + 60_000).toISOString();

describe('sync respects the same permissions as the API', () => {
  beforeAll(async () => {
    const setup = await request(app).post('/api/v1/auth/setup').send({
      businessName: 'Honest Duka',
      name: 'Owner',
      email: 'owner@sync-perm.test',
      password: 'OwnerPass123',
      deviceId: OWNER_DEVICE,
      receiptPrefix: 'OWN'
    });
    owner = { Authorization: `Bearer ${setup.body.accessToken as string}` };

    // An employee who may sell and receive stock, the widest non-owner sync access.
    const created = await request(app).post('/api/v1/users').set(owner).send({
      name: 'Worker',
      email: 'worker@sync-perm.test',
      permissions: { 'sales.make': true, 'stock.view': true, 'stock.receive': true }
    });
    const first = await request(app).post('/api/v1/auth/login').send({
      email: 'worker@sync-perm.test',
      password: created.body.credentials.tempPassword,
      deviceId: WORKER_DEVICE
    });
    await request(app)
      .post('/api/v1/auth/change-password')
      .set({ Authorization: `Bearer ${first.body.accessToken as string}` })
      .send({ currentPassword: created.body.credentials.tempPassword, newPassword: 'WorkerPass123' });
    const login = await request(app).post('/api/v1/auth/login').send({
      email: 'worker@sync-perm.test',
      password: 'WorkerPass123',
      deviceId: WORKER_DEVICE
    });
    worker = { Authorization: `Bearer ${login.body.accessToken as string}` };

    const product = await request(app).post('/api/v1/products').set(owner).send({
      name: 'Soap',
      baseUnitId: PIECE,
      costPerBase: 500,
      pricePerBase: 1000
    });
    productId = product.body.product.id;
    const purchase = await request(app).post('/api/v1/purchases').set(owner).send({
      items: [{ productId, unitId: PIECE, qty: 10, costPerUnit: 500 }]
    });
    purchaseId = purchase.body.purchase.id;
    const sale = await request(app).post('/api/v1/sales').set(owner).send({
      items: [{ productId, unitId: PIECE, qty: 1 }],
      payments: [{ tender: 'cash', amount: 1000 }]
    });
    saleId = sale.body.sale.id;
  });

  it('refuses owner-only records from an employee', async () => {
    const customer = await request(app)
      .post('/api/v1/customers')
      .set(owner)
      .send({ name: 'Grace', phone: '0712345678', creditLimit: 1000 });
    const customerId = customer.body.customer.id as string;
    const supplier = await request(app).post('/api/v1/suppliers').set(owner).send({ name: 'Mbeya Ltd' });
    const supplierId = supplier.body.supplier.id as string;

    const attempts = [
      await push(worker, 'business', 'update', { name: 'Hijacked', tin: '000', updatedAt: later() }),
      await push(worker, 'customers', 'update', { id: customerId, creditLimit: 9_999_999, updatedAt: later() }),
      await push(worker, 'customers', 'delete', { id: customerId }),
      await push(worker, 'suppliers', 'delete', { id: supplierId }),
      await push(worker, 'product_units', 'create', {
        id: randomUUID(),
        productId,
        unitId: DOZEN,
        factor: 12,
        priceOverride: 1
      })
    ];
    for (const attempt of attempts) {
      expect(attempt.status).toBe('error');
      expect(attempt.reason).toMatch(/only the owner/i);
    }

    expect((await db('business').first()).name).toBe('Honest Duka');
    const customerRow = await db('customers').where({ id: customerId }).first();
    expect(customerRow.credit_limit).toBe(1000);
    expect(customerRow.deleted_at).toBeNull();
    expect((await db('suppliers').where({ id: supplierId }).first()).deleted_at).toBeNull();
    expect(await db('product_units').where({ product_id: productId })).toHaveLength(0);
  });

  it('still lets the owner sync those records', async () => {
    const result = await push(owner, 'business', 'update', { name: 'Renamed Duka', updatedAt: later() });
    expect(result.status).toBe('ok');
    expect((await db('business').first()).name).toBe('Renamed Duka');
  });

  it('refuses extra rows on sales and purchases that already exist', async () => {
    const attempts = [
      await push(worker, 'payments', 'create', { id: randomUUID(), saleId, tender: 'cash', amount: 50_000 }),
      await push(worker, 'sale_items', 'create', {
        id: randomUUID(), saleId, productId, productName: 'Soap', unitId: PIECE, unitSymbol: 'pc',
        qty: 1, qtyBase: 1, factor: 1, pricePerUnit: 1, pricePerBase: 1, costPerBase: 0, lineTotal: 1, profit: 1
      }),
      await push(worker, 'purchase_items', 'create', {
        id: randomUUID(), purchaseId, productId, productName: 'Soap', unitId: PIECE, unitSymbol: 'pc',
        qty: 1, qtyBase: 1, factor: 1, costPerBase: 1, lineTotal: 1
      })
    ];
    for (const attempt of attempts) expect(attempt.status).toBe('error');
    expect(await db('payments').where({ sale_id: saleId })).toHaveLength(1);
    expect(await db('sale_items').where({ sale_id: saleId })).toHaveLength(1);
    expect(await db('purchase_items').where({ purchase_id: purchaseId })).toHaveLength(1);
  });

  it('accepts a full offline sale from an employee, including its child rows', async () => {
    const offlineSale = randomUUID();
    const itemId = randomUUID();
    const paymentId = randomUUID();
    const res = await request(app).post('/api/v1/sync/push').set(worker).send({
      batch: [
        {
          id: randomUUID(), entity: 'sales', op: 'create',
          payload: {
            id: offlineSale, receiptNo: 'WRK-000900', deviceId: WORKER_DEVICE, discount: 0,
            items: [{ id: itemId, productId, unitId: PIECE, qty: 1, qtyBase: 1, movementId: randomUUID() }],
            payments: [{ id: paymentId, tender: 'cash', amount: 1000 }]
          }
        },
        { id: randomUUID(), entity: 'sale_items', op: 'create', payload: { id: itemId, saleId: offlineSale } },
        { id: randomUUID(), entity: 'payments', op: 'create', payload: { id: paymentId, saleId: offlineSale } }
      ]
    });
    expect(res.body.results.map((row: { status: string }) => row.status)).toEqual(['ok', 'ok', 'ok']);
  });
});
