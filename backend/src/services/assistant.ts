import { db } from '../db';
import { hasPermission } from '../lib/permissions';
import type { AuthUser } from '../lib/types';
import { getSummary, getTopProducts, resolveRange } from './reports';
import type { Period } from '../lib/time';

export interface AssistantAnswer {
  intent: string;
  answer: string;
  suggestions: string[];
  data?: Record<string, unknown>;
}

const SUGGESTIONS = [
  'How much did we sell today?',
  'Which products are selling best?',
  'Which customers have outstanding debts?',
  'Which products need restocking?',
  'What was our profit this month?',
  'Generate a WhatsApp promotion for new products'
];

function formatTZS(value: number): string {
  return `TZS ${Math.round(Number.isFinite(value) ? value : 0).toLocaleString('en-US')}`;
}

function periodFor(question: string): Period {
  const q = question.toLowerCase();
  if (/\b(today|leo)\b/.test(q)) return 'today';
  if (/\b(week|wiki)\b/.test(q)) return 'week';
  if (/\b(year|mwaka)\b/.test(q)) return 'year';
  return 'month';
}

function canUse(user: AuthUser, permission: 'stock.view' | 'debts.manage'): boolean {
  return hasPermission(user.role, user.permissions, permission);
}

async function businessName(): Promise<string> {
  const business = (await db('business').first()) as { name?: string } | undefined;
  return business?.name?.trim() || 'our shop';
}

async function answerDebts(user: AuthUser): Promise<AssistantAnswer> {
  if (!canUse(user, 'debts.manage')) {
    return {
      intent: 'debts',
      answer: 'You need the "Manage debts" permission to see customer debt details.',
      suggestions: SUGGESTIONS
    };
  }

  const rows = (await db('payments as p')
    .join('sales as s', 's.id', 'p.sale_id')
    .join('customers as c', 'c.id', 's.customer_id')
    .where('s.status', 'completed')
    .where('p.tender', 'credit')
    .where('p.is_reversed', false)
    .groupBy('c.id', 'c.name')
    .select('c.id', 'c.name')
    .sum({ amount: 'p.amount' })
    .orderByRaw('SUM(p.amount) DESC')
    .limit(10)) as Array<{ id: string; name: string; amount: string | number }>;

  if (rows.length === 0) {
    return {
      intent: 'debts',
      answer: 'No customers have outstanding credit right now.',
      suggestions: SUGGESTIONS
    };
  }

  const total = rows.reduce((sum, row) => sum + Number(row.amount), 0);
  const lines = rows.map((row) => `• ${row.name}: ${formatTZS(Number(row.amount))}`);
  return {
    intent: 'debts',
    answer: `Outstanding customer debt: ${formatTZS(total)}\n\n${lines.join('\n')}`,
    suggestions: SUGGESTIONS,
    data: { total, customers: rows.map((row) => ({ name: row.name, amount: Number(row.amount) })) }
  };
}

async function answerLowStock(user: AuthUser): Promise<AssistantAnswer> {
  if (!canUse(user, 'stock.view')) {
    return {
      intent: 'low_stock',
      answer: 'You need the "View stock" permission to see restocking suggestions.',
      suggestions: SUGGESTIONS
    };
  }

  const stockSub = db('stock_movements')
    .select('product_id')
    .sum({ stock_base: 'qty_base' })
    .groupBy('product_id')
    .as('sm');
  const rows = (await db('products as p')
    .leftJoin(stockSub, 'sm.product_id', 'p.id')
    .whereNull('p.deleted_at')
    .where('p.is_active', true)
    .whereRaw('COALESCE(sm.stock_base, 0) <= p.reorder_level_base')
    .select(
      'p.name',
      db.raw('COALESCE(sm.stock_base, 0)::bigint as stock_base'),
      'p.reorder_level_base'
    )
    .orderBy('p.name')
    .limit(10)) as Array<{ name: string; stock_base: number | string; reorder_level_base: number | string }>;

  if (rows.length === 0) {
    return {
      intent: 'low_stock',
      answer: 'No products are at or below their reorder level right now.',
      suggestions: SUGGESTIONS
    };
  }

  const lines = rows.map(
    (row) =>
      `• ${row.name}: ${Number(row.stock_base)} on hand (reorder at ${Number(row.reorder_level_base)})`
  );
  return {
    intent: 'low_stock',
    answer: `${rows.length} product${rows.length === 1 ? '' : 's'} need attention:\n\n${lines.join('\n')}`,
    suggestions: SUGGESTIONS,
    data: { products: rows }
  };
}

async function answerTopProducts(question: string): Promise<AssistantAnswer> {
  const period = periodFor(question);
  const products = await getTopProducts(resolveRange(period), 5, 'revenue');
  if (products.length === 0) {
    return {
      intent: 'top_products',
      answer: 'No sales in this period yet, so there are no best sellers to show.',
      suggestions: SUGGESTIONS
    };
  }

  const lines = products.map(
    (product, index) =>
      `${index + 1}. ${String(product.productName)} — ${formatTZS(Number(product.revenue))} (${Number(product.qtyBase)} units)`
  );
  return {
    intent: 'top_products',
    answer: `Best sellers for ${period}:\n\n${lines.join('\n')}`,
    suggestions: SUGGESTIONS,
    data: { products }
  };
}

async function answerSales(question: string): Promise<AssistantAnswer> {
  const period = periodFor(question);
  const summary = await getSummary(resolveRange(period));
  return {
    intent: 'sales',
    answer: [
      `Sales for ${period}: ${formatTZS(summary.sales)} across ${summary.saleCount} sale${summary.saleCount === 1 ? '' : 's'}.`,
      `Gross profit: ${formatTZS(summary.grossProfit)}.`,
      `Expenses: ${formatTZS(summary.expenses)}.`,
      `Net profit: ${formatTZS(summary.netProfit)}.`
    ].join('\n'),
    suggestions: SUGGESTIONS,
    data: { summary }
  };
}

async function answerPromotion(): Promise<AssistantAnswer> {
  const name = await businessName();
  const products = await getTopProducts(resolveRange('month'), 3, 'revenue');
  const names = products
    .map((product) => String(product.productName ?? '').trim())
    .filter(Boolean);
  const highlight = names.length > 0 ? `, including ${names.join(', ')}` : '';
  const message = `Habari! ${name} has new products in store${highlight}. Visit us today and find your favourite beauty essentials. Asante!`;
  return {
    intent: 'promotion',
    answer: `WhatsApp promotion draft:\n\n${message}\n\nThis is a draft only. Open WhatsApp and send it yourself after reviewing.`,
    suggestions: SUGGESTIONS,
    data: { message }
  };
}

export async function answerBusinessQuestion(
  user: AuthUser,
  question: string
): Promise<AssistantAnswer> {
  const q = question.trim().toLowerCase();

  if (/\b(debt|debts|owe|owed|madeni|credit)\b/.test(q)) return answerDebts(user);
  if (
    /\b(low stock|restock|reorder|out of stock)\b/.test(q) ||
    (q.includes('stock') && (q.includes('low') || q.includes('need')))
  ) {
    return answerLowStock(user);
  }
  if (/\b(best|top|selling|bestseller|popular)\b/.test(q)) return answerTopProducts(question);
  if (/\b(profit|margin)\b/.test(q)) return answerSales(question);
  if (/\b(sale|sales|sell|selling|revenue|sold|turnover)\b/.test(q)) return answerSales(question);
  if (/\b(promo|promotion|whatsapp|announcement|offer|advert)\b/.test(q)) {
    return answerPromotion();
  }

  return {
    intent: 'unknown',
    answer:
      'I can answer questions about sales, profit, best sellers, low stock, customer debts, and draft WhatsApp promotions. Try one of the suggestions below.',
    suggestions: SUGGESTIONS
  };
}
