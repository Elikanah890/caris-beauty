import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

// No test may reach a real AI provider.
vi.mock('node:dns/promises', () => ({ lookup: async () => [{ address: '8.8.8.8', family: 4 }] }));

import { createApp } from '../src/app';

const app = createApp();
const PIECE = '00000000-0000-4000-8000-000000000001';
const password = 'OwnerPassword123!';
let owner: { Authorization: string };

const ask = async (question: string, auth = owner) => {
  const res = await request(app).post('/api/v1/assistant/ask').set(auth).send({ question });
  expect(res.status).toBe(200);
  return res.body as { intent: string; answer: string; provider: string };
};
const saveGrok = (apiKey?: string) =>
  request(app).put('/api/v1/ai/settings').set(owner).send({
    defaultProvider: 'grok',
    defaultModel: 'grok-3-mini',
    fallbackEnabled: true,
    monthlyBudgetUsd: 0,
    providers: [{ provider: 'grok', ...(apiKey && { apiKey }), model: 'grok-3-mini', enabled: true }]
  });
const grokIn = (body: { providers: Array<{ provider: string }> }) =>
  body.providers.find((row) => row.provider === 'grok');
const providerReplies = (status: number, body: unknown) => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

async function employee(name: string, permissions: Record<string, boolean>, deviceId: string) {
  const created = await request(app)
    .post('/api/v1/users')
    .set(owner)
    .send({ name, email: `${name.toLowerCase()}@example.test`, permissions });
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: `${name.toLowerCase()}@example.test`, password: created.body.tempPassword, deviceId });
  const changed = await request(app)
    .post('/api/v1/auth/change-password')
    .set({ Authorization: `Bearer ${login.body.accessToken}` })
    .send({ currentPassword: created.body.tempPassword, newPassword: password });
  return { Authorization: `Bearer ${changed.body.accessToken ?? login.body.accessToken}` };
}

beforeAll(async () => {
  const setup = await request(app).post('/api/v1/auth/setup').send({
    businessName: 'AI Shop', name: 'Owner', email: 'owner@example.test', password, receiptPrefix: 'AIS'
  });
  owner = { Authorization: `Bearer ${setup.body.accessToken}` };
  for (const [name, stock, price] of [['Sugar', 5, 3000], ['Soap', 0, 1500], ['Oil', 4, 900]] as const) {
    const res = await request(app).post('/api/v1/products/with-stock').set(owner).send({
      product: { name, baseUnitId: PIECE, pricePerBase: price, reorderLevelBase: 0 },
      initialStock: { quantity: Math.max(stock, 1), costPerBase: 1000 }
    });
    expect(res.status).toBe(201);
    if (stock === 0) {
      const sale = await request(app).post('/api/v1/sales').set(owner).send({
        items: [{ productId: res.body.product.id, unitId: PIECE, qty: 1 }],
        payments: [{ tender: 'cash', amount: price }]
      });
      expect(sale.status).toBe(201);
    }
  }
});

afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  delete process.env.AI_SETTINGS_ENCRYPTION_KEY;
});

describe('AI provider connection test', () => {
  it('reports a working key, and a rejected key, without a server error', async () => {
    expect((await saveGrok('xai-test-key-1234')).status).toBe(200);

    providerReplies(200, { choices: [{ message: { content: 'OK' } }], usage: { prompt_tokens: 5, completion_tokens: 1 } });
    const good = await request(app).post('/api/v1/ai/providers/grok/test').set(owner);
    expect(good.status).toBe(200);
    expect(good.body).toMatchObject({ ok: true, provider: 'grok', message: 'OK' });

    providerReplies(401, { error: { message: 'Incorrect API key' } });
    const bad = await request(app).post('/api/v1/ai/providers/grok/test').set(owner);
    expect(bad.status).toBe(200);
    expect(bad.body).toMatchObject({ ok: false, errorCode: 'INVALID_KEY', message: 'Incorrect API key' });

    const audit = await request(app).get('/api/v1/audit').set(owner);
    const tests = audit.body.audit.filter((row: { action: string }) => row.action === 'ai.provider_tested');
    expect(tests).toHaveLength(2);
  });
});

describe('a key saved by a server with another encryption secret', () => {
  it('is shown as unusable instead of silently giving canned answers', async () => {
    process.env.AI_SETTINGS_ENCRYPTION_KEY = 'secret-of-the-first-server';
    expect((await saveGrok('xai-test-key-1234')).status).toBe(200);
    const fetchMock = providerReplies(200, {});

    process.env.AI_SETTINGS_ENCRYPTION_KEY = 'secret-of-the-second-server';
    // Saving the form again without retyping the key does not repair it.
    const view = await saveGrok();
    expect(grokIn(view.body)).toMatchObject({ configured: false, keyUnreadable: true, keyHint: null });

    const test = await request(app).post('/api/v1/ai/providers/grok/test').set(owner);
    expect(test.status).toBe(200);
    expect(test.body).toMatchObject({ ok: false, errorCode: 'KEY_UNREADABLE' });

    const answer = await ask('Tell me a joke');
    expect(answer).toMatchObject({ intent: 'unknown', provider: 'local' });
    expect(answer.answer).toContain('AI is not connected');
    expect(fetchMock).not.toHaveBeenCalled();

    const fixed = await saveGrok('xai-test-key-5678');
    expect(grokIn(fixed.body)).toMatchObject({ configured: true, keyUnreadable: false, keyHint: '••••5678' });
  });
});

describe('which products need attention', () => {
  beforeAll(async () => {
    await request(app).put('/api/v1/ai/settings').set(owner).send({
      defaultProvider: 'grok', defaultModel: 'grok-3-mini', fallbackEnabled: true, monthlyBudgetUsd: 0,
      providers: [{ provider: 'grok', clearKey: true }]
    });
  });

  it.each(['what are the proudcts need attention?', 'bidhaa gani zina tatizo?'])(
    'lists the products for "%s"',
    async (question) => {
      const { intent, answer } = await ask(question);
      expect(intent).toBe('attention');
      expect(answer).toContain('Soap: out of stock');
      expect(answer).toContain('Oil sells at');
      expect(answer).not.toContain('Sugar');
    }
  );

  it('does not take over questions about sales, debts or profit', async () => {
    expect((await ask('angalia mauzo ya leo')).intent).toBe('sales');
    expect((await ask('angalia madeni')).intent).toBe('debts');
    expect((await ask('Check today sales')).intent).toBe('sales');
  });

  it('answers staff who can see stock, without cost details', async () => {
    const staff = await employee('Neema', { 'reports.view': true, 'stock.view': true }, '70000000-0000-4000-8000-000000000001');
    const { answer } = await ask('Which products need attention?', staff);
    expect(answer).toContain('Soap: out of stock');
    expect(answer).not.toContain('Oil');

    const noStock = await employee('Juma', { 'reports.view': true, 'stock.view': false }, '70000000-0000-4000-8000-000000000002');
    expect((await ask('Which products need attention?', noStock)).answer).toContain('View stock');
  });
});
