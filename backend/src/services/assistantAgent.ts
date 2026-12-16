import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { HumanMessage, SystemMessage, AIMessage, ToolMessage } from '@langchain/core/messages';
import { getProviderExecutionPlan, getLangChainModelForProvider, recordAiUsage, estimateCostUsdFor } from './ai';
import { hasPermission } from '../lib/permissions';
import type { AuthUser } from '../lib/types';
import {
  toolBusinessOverview, toolProductSearch, toolLowStock, toolDebts, toolTopProducts,
  toolLosses, toolStockValuation, toolCustomers, toolRecentSales, toolAlerts, toolPurchases, toolExpenses, toolEmployees
} from './assistantTools';

type ChatMsg = { role: 'user' | 'assistant'; content: string };

export async function runAssistantAgent(input: {
  user: AuthUser;
  question: string;
  history: ChatMsg[];
  contextSummary: string;
  style?: 'balanced' | 'concise' | 'detailed';
}): Promise<{ ok: true; answer: string; provider: string; model: string; fallbackUsed: boolean } | { ok: false; reason: string }> {
  const plan = await getProviderExecutionPlan();
  if (!plan.ok) return { ok: false, reason: plan.reason };

  const tools = [
    tool(async ({ period }) => JSON.stringify(await toolBusinessOverview(input.user, { period })), {
      name: 'business_overview', description: 'Get business performance summary for a period: today/week/month/year. Includes sales, gross/net profit, expenses, tender breakdown and top profitable products.',
      schema: z.object({ period: z.enum(['today','week','month','year']).optional() }) }),
    tool(async ({ query, limit }) => JSON.stringify(await toolProductSearch(input.user, { query, limit })), {
      name: 'search_products', description: 'Search products by name/barcode/sku/segment. Returns price, cost, stock, reorder level, active status.',
      schema: z.object({ query: z.string().describe('search text'), limit: z.number().int().min(1).max(30).optional() }) }),
    tool(async ({ limit }) => JSON.stringify(await toolLowStock(input.user, { limit })), {
      name: 'low_stock_products', description: 'List products that are out of stock or at/below reorder level.',
      schema: z.object({ limit: z.number().int().min(1).max(50).optional() }) }),
    tool(async ({ limit }) => JSON.stringify(await toolDebts(input.user, { limit })), {
      name: 'outstanding_debts', description: 'List customers with outstanding credit/debt and total owed. Requires debts permission.',
      schema: z.object({ limit: z.number().int().min(1).max(50).optional() }) }),
    tool(async ({ period, by }) => JSON.stringify(await toolTopProducts(input.user, { period, by })), {
      name: 'top_products', description: 'Top products by revenue, profit, or quantity for a period.',
      schema: z.object({ period: z.enum(['today','week','month','year']).optional(), by: z.enum(['revenue','profit','qty']).optional() }) }),
    tool(async ({ period }) => JSON.stringify(await toolLosses(input.user, { period })), {
      name: 'losses_and_loss_products', description: 'Find loss-making products and recorded losses/negative profit for a period.',
      schema: z.object({ period: z.enum(['today','week','month','year']).optional() }) }),
    tool(async () => JSON.stringify(await toolStockValuation()), {
      name: 'stock_valuation', description: 'Get total stock valuation (cost value and retail value) for current inventory.',
      schema: z.object({}) }),
    tool(async ({ query, limit }) => JSON.stringify(await toolCustomers({ query, limit })), {
      name: 'search_customers', description: 'Search customers by name or phone.',
      schema: z.object({ query: z.string().optional(), limit: z.number().int().min(1).max(50).optional() }) }),
    tool(async ({ limit }) => JSON.stringify(await toolRecentSales({ limit })), {
      name: 'recent_sales', description: 'List recent completed sales with totals and receipt numbers.',
      schema: z.object({ limit: z.number().int().min(1).max(30).optional() }) }),
    tool(async ({ period, limit }) => JSON.stringify(await toolPurchases({ period, limit })), {
      name: 'recent_purchases', description: 'List recent purchases with landed costs for a period.',
      schema: z.object({ period: z.enum(['today','week','month','year']).optional(), limit: z.number().int().min(1).max(50).optional() }) }),
    tool(async () => JSON.stringify(await toolAlerts(input.user)), {
      name: 'business_alerts', description: 'Get unusual/suspicious business alerts: selling below cost, out of stock, expiry, unusual purchase prices. Owner only.',
      schema: z.object({}) }),
    tool(async ({ period, limit }) => JSON.stringify(await toolExpenses({ period, limit })), {
      name: 'expenses', description: 'List business expenses and total for a period (today/week/month/year).',
      schema: z.object({ period: z.enum(['today','week','month','year']).optional(), limit: z.number().int().min(1).max(50).optional() }) }),
    tool(async () => JSON.stringify(await toolEmployees(input.user)), {
      name: 'employees', description: 'List employees/staff users and status. Owner only.',
      schema: z.object({}) }),
  ];

  const system = [
    'You are Caris AI, a business assistant for this shop ERP.',
    'Use tools to fetch real data before answering questions about sales, profit, stock, debts, customers, products, expenses, purchases, alerts, or employees.',
    'Never invent data. Never claim to change data. You are read-only.',
    'Give practical recommendations when useful.',
    'Reply in plain text only. Do not use markdown, asterisks, hashes, backticks, tables, or bullet symbols. Use short paragraphs and numbered lists like 1. 2. 3. when needed.',
    'Use TZS for money.',
    input.style === 'concise' ? 'Response style: concise. Answer in as few words as possible, 1-3 short sentences.'
      : input.style === 'detailed' ? 'Response style: detailed. Explain clearly with context, key figures, and concrete next steps.'
      : 'Response style: balanced. Be clear, practical and moderately detailed.',
    'If the user writes Swahili, reply in Swahili.',
    `Current user role: ${input.user.role}.`,
    input.contextSummary ? `Business context snapshot: ${input.contextSummary.slice(0, 4000)}` : ''
  ].filter(Boolean).join('\n');

  const makeMessages = () => {
    const msgs: any[] = [new SystemMessage(system)];
    for (const m of input.history.slice(-10)) msgs.push(m.role === 'user' ? new HumanMessage(m.content) : new AIMessage(m.content));
    msgs.push(new HumanMessage(input.question));
    return msgs;
  };

  let lastErr = 'provider_error';
  for (const candidate of plan.candidates) {
    try {
      const { model, resolved } = await getLangChainModelForProvider(candidate);
      const modelWithTools = (model as any).bindTools(tools);
      const messages = makeMessages();
      let aiMsg: any = await modelWithTools.invoke(messages);
      let guard = 0;
      while (aiMsg.tool_calls && aiMsg.tool_calls.length > 0 && guard < 3) {
        guard += 1;
        messages.push(aiMsg);
        for (const tc of aiMsg.tool_calls) {
          const t = tools.find((x) => x.name === tc.name);
          let result = '{"error":"Unknown tool"}';
          if (t) { try { result = await (t as any).invoke(tc.args ?? {}); } catch (e: any) { result = JSON.stringify({ error: e?.message ?? 'tool failed' }); } }
          messages.push(new ToolMessage({ tool_call_id: tc.id ?? tc.name, content: String(result).slice(0, 6000) }));
        }
        aiMsg = await modelWithTools.invoke(messages);
      }
      const answer = typeof aiMsg.content === 'string' ? aiMsg.content : (Array.isArray(aiMsg.content) ? aiMsg.content.map((p: any) => p?.text ?? '').join('\n') : String(aiMsg.content ?? ''));
      // estimate usage (LangChain metadata varies by provider)
      const usageMeta = (aiMsg?.usage_metadata ?? aiMsg?.response_metadata?.tokenUsage ?? aiMsg?.response_metadata?.usage ?? {}) as any;
      const inTok = Number(usageMeta.input_tokens ?? usageMeta.promptTokens ?? usageMeta.prompt_tokens ?? 0) || Math.ceil((system.length + input.question.length) / 4);
      const outTok = Number(usageMeta.output_tokens ?? usageMeta.completionTokens ?? usageMeta.completion_tokens ?? 0) || Math.ceil(answer.length / 4);
      const cost = estimateCostUsdFor(candidate.provider, resolved, inTok, outTok);
      await recordAiUsage({ provider: candidate.provider, model: resolved, inputTokens: inTok, outputTokens: outTok, estimatedCostUsd: cost, success: true });
      return { ok: true, answer: answer.trim() || 'I could not generate an answer.', provider: candidate.provider, model: resolved, fallbackUsed: candidate.provider !== plan.defaultProvider };
    } catch (err: any) {
      lastErr = err?.message ?? 'provider_error';
      await recordAiUsage({ provider: candidate.provider, model: candidate.model, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, success: false, errorCode: String(lastErr).slice(0, 80) });
      continue;
    }
  }
  return { ok: false, reason: lastErr };
}
