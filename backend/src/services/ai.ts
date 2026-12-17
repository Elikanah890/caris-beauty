import { db } from '../db';
import { writeAudit } from '../lib/audit';
import { decryptSecret, encryptSecret, maskSecret } from '../lib/crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export type AiProviderId = string;
export type AiProtocol = 'openai_compatible' | 'anthropic';
export type AiAuthType = 'bearer' | 'x-api-key' | 'none';

export interface ProviderPreset {
  id: string;
  name: string;
  protocol: AiProtocol;
  baseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  note?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: 'grok', name: 'Grok (xAI) / Groq', protocol: 'openai_compatible', baseUrl: 'https://api.x.ai/v1', defaultModel: 'grok-3-mini', suggestedModels: ['grok-3-mini','grok-4','openai/gpt-oss-20b','openai/gpt-oss-120b','llama-3.3-70b-versatile','llama-3.1-8b-instant'], note: 'xAI key uses xAI endpoint. A Groq key (gsk_...) auto-uses Groq endpoint.' },
  { id: 'openai', name: 'OpenAI', protocol: 'openai_compatible', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', suggestedModels: ['gpt-4o-mini','gpt-4o','gpt-4.1-mini','gpt-4.1'] },
  { id: 'claude', name: 'Claude (Anthropic)', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', defaultModel: 'claude-3-5-haiku-latest', suggestedModels: ['claude-3-5-haiku-latest','claude-3-5-sonnet-latest','claude-3-7-sonnet-latest','claude-sonnet-4-20250514'] },
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai_compatible', baseUrl: 'https://api.deepseek.com', defaultModel: 'deepseek-chat', suggestedModels: ['deepseek-chat','deepseek-reasoner'] },
  { id: 'openrouter', name: 'OpenRouter (many models)', protocol: 'openai_compatible', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-4o-mini', suggestedModels: ['openai/gpt-4o-mini','anthropic/claude-3.5-sonnet','google/gemini-2.0-flash-001','meta-llama/llama-3.3-70b-instruct'] },
  { id: 'together', name: 'Together AI', protocol: 'openai_compatible', baseUrl: 'https://api.together.xyz/v1', defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', suggestedModels: ['meta-llama/Llama-3.3-70B-Instruct-Turbo','Qwen/Qwen2.5-72B-Instruct-Turbo'] },
  { id: 'mistral', name: 'Mistral', protocol: 'openai_compatible', baseUrl: 'https://api.mistral.ai/v1', defaultModel: 'mistral-small-latest', suggestedModels: ['mistral-small-latest','mistral-large-latest'] },
  { id: 'gemini', name: 'Gemini (OpenAI-compatible)', protocol: 'openai_compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', defaultModel: 'gemini-2.0-flash', suggestedModels: ['gemini-2.0-flash','gemini-1.5-pro'] },
  { id: 'custom', name: 'Custom (OpenAI-compatible)', protocol: 'openai_compatible', baseUrl: '', defaultModel: '', suggestedModels: [], note: 'Any OpenAI-compatible /v1 chat completions API.' }
];

export const DEFAULT_MODELS: Record<string, string> = Object.fromEntries(
  PROVIDER_PRESETS.filter((p) => p.id !== 'custom').map((p) => [p.id, p.defaultModel])
);
export const PROVIDER_LABELS: Record<string, string> = Object.fromEntries(
  PROVIDER_PRESETS.filter((p) => p.id !== 'custom').map((p) => [p.id, p.name])
);
// Back-compat exports
export const AI_PROVIDERS = ['grok', 'openai', 'claude', 'deepseek'] as const;

interface ProviderConfigRow {
  provider: string;
  name: string | null;
  kind: string | null;
  protocol: string | null;
  base_url: string | null;
  auth_type: string | null;
  extra_headers_encrypted: string | null;
  api_key_encrypted: string | null;
  model: string | null;
  enabled: boolean;
  priority: number | null;
}
interface SettingsRow {
  default_provider: string;
  default_model: string;
  fallback_enabled: boolean;
  monthly_budget_usd: string | number;
}
export interface ProviderMessage { role: 'user' | 'assistant'; content: string; }

class ProviderError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

export function isProviderError(err: unknown): err is ProviderError { return err instanceof ProviderError; }

export function normalizeProviderId(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

function presetFor(id: string): ProviderPreset | undefined { return PROVIDER_PRESETS.find((p) => p.id === id); }

function isGroqKey(apiKey: string): boolean { return apiKey.startsWith('gsk_'); }

function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const parts = ip.split('.').map((n) => Number(n));
    const a = parts[0] ?? -1;
    const b = parts[1] ?? -1;
    const c = parts[2] ?? -1;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // cgnat
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a >= 224) return true; // multicast/reserved
    return false;
  }
  if (v === 6) {
    const n = ip.toLowerCase();
    if (n === '::1' || n === '::') return true;
    if (n.startsWith('fe80:') || n.startsWith('fc') || n.startsWith('fd')) return true; // link-local/ula
    if (n.startsWith('::ffff:')) return isPrivateIp(n.replace('::ffff:', ''));
    return false;
  }
  return true;
}

export async function assertSafeBaseUrl(raw: string): Promise<string> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ProviderError('INVALID_URL', 'Invalid base URL'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ProviderError('INVALID_URL', 'Only http/https URLs are allowed');
  if (url.protocol !== 'https:') {
    // allow http only for non-private localhost? no - block private; but safer to require https for non-local.
    // We'll allow http but still SSRF-check; many local dev use http but we block localhost/private anyway.
  }
  if (url.username || url.password) throw new ProviderError('INVALID_URL', 'URL must not contain credentials');
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new ProviderError('INVALID_URL', 'Local/private host is not allowed');
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new ProviderError('INVALID_URL', 'Private/network-local IP is not allowed');
  } else {
    try {
      const results = await lookup(host, { all: true, verbatim: true });
      if (!results.length) throw new ProviderError('INVALID_URL', 'Host could not be resolved');
      for (const r of results) {
        if (isPrivateIp(r.address)) throw new ProviderError('INVALID_URL', 'Host resolves to a private IP (blocked)');
      }
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError('INVALID_URL', 'Host could not be resolved');
    }
  }
  return url.toString().replace(/\/$/, '');
}

function normalizeBaseUrl(baseUrl: string | null | undefined, fallback: string): string {
  const v = (baseUrl ?? '').trim() || fallback;
  return v.replace(/\/$/, '');
}

function resolvedOpenAiCompatConfig(provider: ProviderConfigRow, apiKey: string, model: string): { url: string; model: string; headers: Record<string,string> } {
  const id = provider.provider;
  const preset = presetFor(id);
  let base = normalizeBaseUrl(provider.base_url, preset?.baseUrl || 'https://api.openai.com/v1');
  let resolvedModel = model || provider.model || preset?.defaultModel || DEFAULT_MODELS[id] || 'gpt-4o-mini';
  // Back-compat: Grok row + Groq key => Groq endpoint/model
  if (id === 'grok' && isGroqKey(apiKey)) {
    base = 'https://api.groq.com/openai/v1';
    if (!resolvedModel || resolvedModel === 'grok-3-mini' || resolvedModel.startsWith('grok-')) {
      resolvedModel = 'openai/gpt-oss-20b';
    }
  }
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  return { url, model: resolvedModel, headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` } };
}

function resolvedAnthropicConfig(provider: ProviderConfigRow, apiKey: string, model: string): { url: string; model: string; headers: Record<string,string> } {
  const preset = presetFor(provider.provider);
  const base = normalizeBaseUrl(provider.base_url, preset?.baseUrl || 'https://api.anthropic.com');
  const url = base.endsWith('/v1/messages') ? base : (base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`);
  return {
    url,
    model: model || provider.model || preset?.defaultModel || DEFAULT_MODELS[provider.provider] || 'claude-3-5-haiku-latest',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
  };
}

function estimateTokens(text: string): number { return Math.max(1, Math.ceil(text.length / 4)); }

function estimateCostUsd(provider: string, model: string, inputTokens: number, outputTokens: number): number {
  const m = (model || '').toLowerCase();
  let inputRate = 0.5; let outputRate = 1.5;
  if (provider === 'grok' || provider === 'groq') { inputRate = m.includes('grok-4') ? 3 : 0.3; outputRate = m.includes('grok-4') ? 15 : 0.5; }
  else if (provider === 'openai') { if (m.includes('mini')) { inputRate = 0.15; outputRate = 0.6; } else { inputRate = 2.5; outputRate = 10; } }
  else if (provider === 'claude' || provider === 'anthropic') { if (m.includes('haiku')) { inputRate = 0.8; outputRate = 4; } else if (m.includes('opus')) { inputRate = 15; outputRate = 75; } else { inputRate = 3; outputRate = 15; } }
  else if (provider === 'deepseek') { inputRate = 0.27; outputRate = 1.1; }
  else if (provider === 'gemini') { inputRate = 0.1; outputRate = 0.4; }
  else { inputRate = 0.2; outputRate = 0.8; } // safe default for custom
  return Number(((inputTokens / 1_000_000) * inputRate + (outputTokens / 1_000_000) * outputRate).toFixed(6));
}
export function estimateCostUsdFor(provider: AiProviderId, model: string, inputTokens: number, outputTokens: number) { return estimateCostUsd(provider, model, inputTokens, outputTokens); }

export async function getSettingsRow(): Promise<SettingsRow> {
  const row = (await db('ai_settings').where({ id: 1 }).first()) as SettingsRow | undefined;
  if (row) return row;
  await db('ai_settings').insert({ id: 1, default_provider: 'grok', default_model: DEFAULT_MODELS.grok || 'grok-3-mini', fallback_enabled: true, monthly_budget_usd: 0 });
  return { default_provider: 'grok', default_model: DEFAULT_MODELS.grok || 'grok-3-mini', fallback_enabled: true, monthly_budget_usd: 0 };
}

export async function getProviderRows(): Promise<ProviderConfigRow[]> {
  return (await db('ai_provider_configs').select('*').orderBy('priority', 'asc').orderBy('provider', 'asc')) as ProviderConfigRow[];
}

export async function getMonthlyUsage() {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const rows = (await db('ai_usage')
    .where('created_at', '>=', monthStart)
    .groupBy('provider')
    .select('provider', db.raw('COUNT(*)::int as calls'), db.raw('COALESCE(SUM(input_tokens), 0)::bigint as input_tokens'), db.raw('COALESCE(SUM(output_tokens), 0)::bigint as output_tokens'), db.raw('COALESCE(SUM(estimated_cost_usd), 0) as estimated_cost_usd'))) as Array<any>;
  const byProvider = rows.map((row) => ({ provider: row.provider, calls: Number(row.calls), inputTokens: Number(row.input_tokens), outputTokens: Number(row.output_tokens), estimatedCostUsd: Number(row.estimated_cost_usd) }));
  const totals = byProvider.reduce((sum, row) => ({ calls: sum.calls + row.calls, inputTokens: sum.inputTokens + row.inputTokens, outputTokens: sum.outputTokens + row.outputTokens, estimatedCostUsd: sum.estimatedCostUsd + row.estimatedCostUsd }), { calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 });
  return { monthStart: monthStart.toISOString(), ...totals, estimatedCostUsd: Number(totals.estimatedCostUsd.toFixed(6)), byProvider };
}

export async function getAiSettingsView() {
  const settings = await getSettingsRow();
  const configs = await getProviderRows();
  const usage = await getMonthlyUsage();
  const budget = Number(settings.monthly_budget_usd ?? 0);
  const providers = configs.map((config) => {
    const preset = presetFor(config.provider);
    const key = decryptSecret(config.api_key_encrypted);
    return {
      provider: config.provider,
      name: config.name || preset?.name || config.provider,
      kind: config.kind || (preset ? 'builtin' : 'custom'),
      protocol: (config.protocol as AiProtocol) || preset?.protocol || 'openai_compatible',
      baseUrl: config.base_url || preset?.baseUrl || '',
      configured: Boolean(key),
      // Saved, but encrypted by a server with a different secret. It has to be
      // entered again here, so never show it as working.
      keyUnreadable: Boolean(config.api_key_encrypted) && !key,
      keyHint: maskSecret(key),
      model: config.model || preset?.defaultModel || '',
      defaultModel: preset?.defaultModel || config.model || '',
      suggestedModels: preset?.suggestedModels ?? [],
      enabled: config.enabled ?? true,
      priority: config.priority ?? 100
    };
  });
  // ensure core builtins appear even if missing in db
  for (const p of PROVIDER_PRESETS.filter((x) => x.id !== 'custom')) {
    if (!providers.find((r) => r.provider === p.id)) {
      providers.push({ provider: p.id, name: p.name, kind: 'builtin', protocol: p.protocol, baseUrl: p.baseUrl, configured: false, keyUnreadable: false, keyHint: null, model: p.defaultModel, defaultModel: p.defaultModel, suggestedModels: p.suggestedModels, enabled: false, priority: 999 });
    }
  }
  providers.sort((a,b) => (a.priority - b.priority) || a.name.localeCompare(b.name));
  return {
    settings: { defaultProvider: settings.default_provider, defaultModel: settings.default_model, fallbackEnabled: Boolean(settings.fallback_enabled), monthlyBudgetUsd: budget },
    providers,
    presets: PROVIDER_PRESETS,
    usage: { ...usage, monthlyBudgetUsd: budget, budgetExceeded: budget > 0 && usage.estimatedCostUsd >= budget }
  };
}

export interface UpdateAiSettingsInput {
  defaultProvider: AiProviderId;
  defaultModel: string;
  fallbackEnabled: boolean;
  monthlyBudgetUsd: number;
  providers?: Array<{
    provider: AiProviderId;
    name?: string | null;
    protocol?: AiProtocol | null;
    baseUrl?: string | null;
    apiKey?: string | null;
    clearKey?: boolean;
    model?: string | null;
    enabled?: boolean;
    priority?: number | null;
  }>;
}

export async function updateAiSettings(userId: string, input: UpdateAiSettingsInput) {
  const changedProviders: string[] = [];
  const defaultProvider = normalizeProviderId(input.defaultProvider) || 'grok';
  await db.transaction(async (trx) => {
    await trx('ai_settings')
      .where({ id: 1 })
      .update({
        default_provider: defaultProvider,
        default_model: input.defaultModel.trim() || DEFAULT_MODELS[defaultProvider] || input.defaultModel.trim(),
        fallback_enabled: input.fallbackEnabled,
        monthly_budget_usd: input.monthlyBudgetUsd,
        updated_at: trx.fn.now()
      });

    for (const entry of input.providers ?? []) {
      const provider = normalizeProviderId(String(entry.provider || ''));
      if (!provider) continue;
      const existing = await trx('ai_provider_configs').where({ provider }).first();
      const preset = presetFor(provider);
      const patch: Record<string, unknown> = { updated_at: trx.fn.now() };
      if (entry.name !== undefined) patch.name = entry.name?.trim() || preset?.name || provider;
      if (entry.protocol !== undefined) patch.protocol = entry.protocol || preset?.protocol || 'openai_compatible';
      if (entry.baseUrl !== undefined) {
        const base = (entry.baseUrl ?? '').trim();
        if (base) {
          // SSRF validation at save time too
          await assertSafeBaseUrl(base);
          patch.base_url = base.replace(/\/$/, '');
        } else {
          patch.base_url = preset?.baseUrl || null;
        }
      }
      if (entry.apiKey && entry.apiKey.trim()) patch.api_key_encrypted = encryptSecret(entry.apiKey.trim());
      else if (entry.clearKey) patch.api_key_encrypted = null;
      if (entry.model !== undefined) patch.model = entry.model?.trim() || null;
      if (entry.enabled !== undefined) patch.enabled = entry.enabled;
      if (entry.priority !== undefined && entry.priority !== null) patch.priority = Number(entry.priority);

      if (!existing) {
        await trx('ai_provider_configs').insert({
          provider,
          name: (patch.name as string) || preset?.name || provider,
          kind: preset ? 'builtin' : 'custom',
          protocol: (patch.protocol as string) || preset?.protocol || 'openai_compatible',
          base_url: (patch.base_url as string | null) ?? preset?.baseUrl ?? null,
          auth_type: preset?.protocol === 'anthropic' ? 'x-api-key' : 'bearer',
          api_key_encrypted: (patch.api_key_encrypted as string | null) ?? null,
          model: (patch.model as string | null) ?? preset?.defaultModel ?? null,
          enabled: (patch.enabled as boolean) ?? false,
          priority: (patch.priority as number) ?? 100
        });
      } else if (Object.keys(patch).length > 1) {
        await trx('ai_provider_configs').where({ provider }).update(patch);
      } else {
        continue;
      }
      changedProviders.push(provider);
    }

    await writeAudit(trx, { userId, action: 'ai.settings_updated', entity: 'ai_settings', entityId: null, details: { defaultProvider, defaultModel: input.defaultModel, fallbackEnabled: input.fallbackEnabled, monthlyBudgetUsd: input.monthlyBudgetUsd, providersUpdated: changedProviders } });
  });
  return getAiSettingsView();
}

async function callProvider(providerRow: ProviderConfigRow, model: string, apiKey: string, system: string, messages: ProviderMessage[]): Promise<{ text: string; inputTokens: number; outputTokens: number; model: string }> {
  const protocol = (providerRow.protocol || presetFor(providerRow.provider)?.protocol || 'openai_compatible') as AiProtocol;
  const resolved = protocol === 'anthropic'
    ? resolvedAnthropicConfig(providerRow, apiKey, model)
    : resolvedOpenAiCompatConfig(providerRow, apiKey, model);

  await assertSafeBaseUrl(resolved.url);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const body = protocol === 'anthropic'
      ? { model: resolved.model, max_tokens: 700, system, messages: messages.map((m) => ({ role: m.role, content: m.content })) }
      : { model: resolved.model, temperature: 0.2, max_tokens: 700, messages: [{ role: 'system', content: system }, ...messages.map((m) => ({ role: m.role, content: m.content }))] };

    const response = await fetch(resolved.url, { method: 'POST', signal: controller.signal, headers: resolved.headers, body: JSON.stringify(body), redirect: 'manual' as any });
    if (response.status >= 300 && response.status < 400) {
      throw new ProviderError('INVALID_URL', 'Provider redirect blocked');
    }
    const rawText = await response.text();
    let data: Record<string, unknown> = {};
    try { data = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {}; } catch { data = {}; }
    if (!response.ok) {
      const status = response.status;
      const code = status === 401 || status === 403 ? 'INVALID_KEY' : status === 429 ? 'RATE_LIMITED' : status === 402 ? 'NO_CREDIT' : status >= 500 ? 'PROVIDER_ERROR' : 'REQUEST_FAILED';
      const message = (data.error as { message?: string } | undefined)?.message ?? `Provider request failed (${status})`;
      throw new ProviderError(code, message);
    }

    if (protocol === 'anthropic') {
      const content = (data.content as Array<{ type?: string; text?: string }> | undefined) ?? [];
      const text = content.filter((part) => part.type === 'text' && part.text).map((part) => part.text).join('\n').trim();
      const usage = (data.usage as { input_tokens?: number; output_tokens?: number } | undefined) ?? {};
      return { text, inputTokens: Number(usage.input_tokens ?? estimateTokens(system + JSON.stringify(messages))), outputTokens: Number(usage.output_tokens ?? estimateTokens(text)), model: resolved.model };
    }
    const choices = (data.choices as Array<{ message?: { content?: string } }> | undefined) ?? [];
    const text = choices[0]?.message?.content?.trim() ?? '';
    const usage = (data.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined) ?? {};
    return { text, inputTokens: Number(usage.prompt_tokens ?? estimateTokens(system + JSON.stringify(messages))), outputTokens: Number(usage.completion_tokens ?? estimateTokens(text)), model: resolved.model };
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    if ((err as Error)?.name === 'AbortError') throw new ProviderError('TIMEOUT', 'Provider request timed out');
    throw new ProviderError('NETWORK_ERROR', (err as Error)?.message ?? 'Provider unreachable');
  } finally {
    clearTimeout(timer);
  }
}

export async function recordAiUsage(input: { provider: string; model: string | null; inputTokens: number; outputTokens: number; estimatedCostUsd: number; success: boolean; errorCode?: string | null; }) {
  await db('ai_usage').insert({
    provider: input.provider, model: input.model, input_tokens: input.inputTokens, output_tokens: input.outputTokens,
    estimated_cost_usd: input.estimatedCostUsd, success: input.success, error_code: input.errorCode ?? null
  }).catch(() => undefined);
}

async function getProviderRow(provider: string): Promise<ProviderConfigRow | undefined> {
  const p = normalizeProviderId(provider);
  return (await db('ai_provider_configs').where({ provider: p }).first()) as ProviderConfigRow | undefined;
}

function providerName(row: ProviderConfigRow): string { return row.name || presetFor(row.provider)?.name || row.provider; }

export async function testProviderConnection(userId: string, provider: AiProviderId) {
  const config = await getProviderRow(provider);
  if (!config) return { ok: false as const, errorCode: 'NOT_CONFIGURED', message: 'Provider not found. Save it first.' };
  const apiKey = decryptSecret(config.api_key_encrypted);
  if (!apiKey) {
    return config.api_key_encrypted
      ? { ok: false as const, errorCode: 'KEY_UNREADABLE', message: 'The saved key was encrypted by another server. Paste the API key again and save.' }
      : { ok: false as const, errorCode: 'NOT_CONFIGURED', message: 'Add an API key first.' };
  }
  const model = config.model || presetFor(config.provider)?.defaultModel || DEFAULT_MODELS[config.provider] || '';
  const started = Date.now();
  try {
    const result = await callProvider(config, model, apiKey, 'Reply with exactly: OK', [{ role: 'user', content: 'Connectivity test. Reply with OK.' }]);
    const cost = estimateCostUsd(config.provider, result.model, result.inputTokens, result.outputTokens);
    await recordAiUsage({ provider: config.provider, model: result.model, inputTokens: result.inputTokens, outputTokens: result.outputTokens, estimatedCostUsd: cost, success: true });
    await db.transaction(async (trx) => { await writeAudit(trx, { userId, action: 'ai.provider_tested', entity: 'ai_provider', entityId: null, details: { provider: config.provider, model: result.model, ok: true, latencyMs: Date.now() - started } }); });
    return { ok: true as const, provider: config.provider, model: result.model, latencyMs: Date.now() - started, message: result.text || 'Connection successful.' };
  } catch (err) {
    const code = err instanceof ProviderError ? err.code : 'PROVIDER_ERROR';
    const message = err instanceof Error ? err.message : 'Connection failed';
    await recordAiUsage({ provider: config.provider, model, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, success: false, errorCode: code });
    await db.transaction(async (trx) => { await writeAudit(trx, { userId, action: 'ai.provider_tested', entity: 'ai_provider', entityId: null, details: { provider: config.provider, model, ok: false, errorCode: code, latencyMs: Date.now() - started } }); });
    return { ok: false as const, provider: config.provider, model, latencyMs: Date.now() - started, errorCode: code, message };
  }
}

export type AiAnswerResult =
  | { ok: true; provider: AiProviderId; model: string; answer: string; inputTokens: number; outputTokens: number; estimatedCostUsd: number; fallbackUsed: boolean; }
  | { ok: false; reason: 'not_configured' | 'spending_limit' | 'provider_error'; errorCode?: string };

async function selectCandidates(settings: SettingsRow, configs: ProviderConfigRow[]): Promise<ProviderConfigRow[]> {
  const usable = (p: ProviderConfigRow) => Boolean(p.api_key_encrypted) && (p.enabled ?? true);
  const byId = new Map(configs.map((c) => [c.provider, c]));
  const ordered: ProviderConfigRow[] = [];
  const def = byId.get(settings.default_provider);
  if (def && usable(def)) ordered.push(def);
  if (settings.fallback_enabled) {
    for (const c of configs) {
      if (c.provider !== settings.default_provider && usable(c)) ordered.push(c);
    }
  }
  return ordered;
}

export type ResolvedProviderCandidate = { provider: string; model: string; apiKey: string; protocol: AiProtocol; baseUrl: string; name: string };
export async function getProviderExecutionPlan(): Promise<{
  ok: true;
  candidates: ResolvedProviderCandidate[];
  defaultProvider: string;
  monthlyBudgetUsd: number;
  estimatedCostUsed: number;
} | { ok: false; reason: 'not_configured' | 'spending_limit' }> {
  const settings = await getSettingsRow();
  const configs = await getProviderRows();
  const usage = await getMonthlyUsage();
  const budget = Number(settings.monthly_budget_usd ?? 0);
  if (budget > 0 && usage.estimatedCostUsd >= budget) return { ok: false, reason: 'spending_limit' };
  const candidates = await selectCandidates(settings, configs);
  const resolved = candidates.flatMap((c): ResolvedProviderCandidate[] => {
    const apiKey = decryptSecret(c.api_key_encrypted);
    if (!apiKey) return [];
    const preset = presetFor(c.provider);
    const protocol = (c.protocol || preset?.protocol || 'openai_compatible') as AiProtocol;
    const model = c.model || (c.provider === settings.default_provider ? settings.default_model : null) || preset?.defaultModel || DEFAULT_MODELS[c.provider] || preset?.suggestedModels?.[0] || 'gpt-4o-mini';
    const baseUrl = c.base_url || preset?.baseUrl || '';
    return [{ provider: c.provider, model, apiKey, protocol, baseUrl, name: providerName(c) }];
  });
  if (resolved.length === 0) return { ok: false, reason: 'not_configured' };
  return { ok: true, candidates: resolved, defaultProvider: settings.default_provider, monthlyBudgetUsd: budget, estimatedCostUsed: usage.estimatedCostUsd };
}

export async function generateAiAnswer(input: { system: string; messages: ProviderMessage[]; }): Promise<AiAnswerResult> {
  const plan = await getProviderExecutionPlan();
  if (!plan.ok) return plan;
  const configs = await getProviderRows();
  let lastCode = 'PROVIDER_ERROR';
  for (const candidate of plan.candidates) {
    const row = configs.find((c) => c.provider === candidate.provider);
    if (!row) continue;
    try {
      const result = await callProvider(row, candidate.model, candidate.apiKey, input.system, input.messages);
      const cost = estimateCostUsd(candidate.provider, result.model, result.inputTokens, result.outputTokens);
      await recordAiUsage({ provider: candidate.provider, model: result.model, inputTokens: result.inputTokens, outputTokens: result.outputTokens, estimatedCostUsd: cost, success: true });
      return { ok: true, provider: candidate.provider, model: result.model, answer: result.text, inputTokens: result.inputTokens, outputTokens: result.outputTokens, estimatedCostUsd: cost, fallbackUsed: candidate.provider !== plan.defaultProvider };
    } catch (err) {
      lastCode = err instanceof ProviderError ? err.code : 'PROVIDER_ERROR';
      await recordAiUsage({ provider: candidate.provider, model: candidate.model, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, success: false, errorCode: lastCode });
    }
  }
  return { ok: false, reason: 'provider_error', errorCode: lastCode };
}

// For agent: build LangChain model from resolved provider config
export async function getLangChainModelForProvider(candidate: { provider: string; model: string; apiKey: string; protocol: AiProtocol; baseUrl: string }) {
  const { ChatOpenAI } = await import('@langchain/openai');
  const { ChatAnthropic } = await import('@langchain/anthropic');
  const preset = presetFor(candidate.provider);
  if (candidate.protocol === 'anthropic') {
    const base = normalizeBaseUrl(candidate.baseUrl, preset?.baseUrl || 'https://api.anthropic.com');
    return { model: new ChatAnthropic({ apiKey: candidate.apiKey, model: candidate.model, temperature: 0.2, maxTokens: 700, clientOptions: { baseURL: base } }) as any, resolved: candidate.model };
  }
  // openai compatible
  let base = normalizeBaseUrl(candidate.baseUrl, preset?.baseUrl || 'https://api.openai.com/v1');
  let model = candidate.model;
  if (candidate.provider === 'grok' && isGroqKey(candidate.apiKey)) {
    base = 'https://api.groq.com/openai/v1';
    if (!model || model === 'grok-3-mini' || model.startsWith('grok-')) model = 'openai/gpt-oss-20b';
  }
  await assertSafeBaseUrl(base);
  return { model: new ChatOpenAI({ apiKey: candidate.apiKey, model, temperature: 0.2, maxTokens: 700, configuration: { baseURL: base } }) as any, resolved: model };
}
