import { db } from '../db';
import { getSummary, getTopProducts, getProductProfit, getStockValuation, getPurchaseReport, getLossReport, resolveRange } from './reports';
import { getMonitoringAlerts } from './monitoring';
import { hasPermission } from '../lib/permissions';
import type { AuthUser } from '../lib/types';
import type { Period } from '../lib/time';

function period(p?: string): Period {
  if (p === 'today' || p === 'week' || p === 'month' || p === 'year') return p;
  return 'month';
}

export async function toolBusinessOverview(user: AuthUser, input: { period?: string }) {
  const range = resolveRange(period(input.period));
  const summary = await getSummary(range);
  const top = await getProductProfit(range, 5);
  return { period: period(input.period), summary, topProducts: top };
}

export async function toolProductSearch(user: AuthUser, input: { query: string; limit?: number }) {
  const q = String(input.query ?? '').trim();
  const limit = Math.min(Math.max(Number(input.limit ?? 10), 1), 30);
  const stockSub = db('stock_movements')
    .select('product_id')
    .sum({ stock_base: 'qty_base' })
    .groupBy('product_id')
    .as('sm');
  let query = db('products as p')
    .leftJoin(stockSub, 'sm.product_id', 'p.id')
    .whereNull('p.deleted_at')
    .select(
      'p.id', 'p.name', 'p.segment', 'p.variant', 'p.barcode', 'p.sku',
      'p.price_per_base', 'p.cost_per_base', 'p.reorder_level_base', 'p.is_active',
      db.raw('COALESCE(sm.stock_base,0)::bigint as stock_base')
    )
    .orderBy('p.name')
    .limit(limit);
  if (q) {
    query = query.where((builder) => {
      builder.whereILike('p.name', `%${q}%`)
        .orWhereILike('p.barcode', `%${q}%`)
        .orWhereILike('p.sku', `%${q}%`)
        .orWhereILike('p.segment', `%${q}%`);
    });
  }
  return await query;
}

export async function toolLowStock(user: AuthUser, input: { limit?: number }) {
  if (!hasPermission(user.role, user.permissions, 'stock.view')) return { error: 'No stock.view permission' };
  const limit = Math.min(Math.max(Number(input.limit ?? 20), 1), 50);
  const stockSub = db('stock_movements')
    .select('product_id')
    .sum({ stock_base: 'qty_base' })
    .groupBy('product_id')
    .as('sm');
  return await db('products as p')
    .leftJoin(stockSub, 'sm.product_id', 'p.id')
    .whereNull('p.deleted_at')
    .where('p.is_active', true)
    .whereRaw('COALESCE(sm.stock_base,0) <= p.reorder_level_base')
    .select('p.id', 'p.name', 'p.reorder_level_base', db.raw('COALESCE(sm.stock_base,0)::bigint as stock_base'))
    .orderByRaw('COALESCE(sm.stock_base,0) asc')
    .limit(limit);
}

export async function toolDebts(user: AuthUser, input: { limit?: number }) {
  if (!hasPermission(user.role, user.permissions, 'debts.manage')) return { error: 'No debts.manage permission' };
  const limit = Math.min(Math.max(Number(input.limit ?? 20), 1), 50);
  const rows = await db('payments as p')
    .join('sales as s', 's.id', 'p.sale_id')
    .join('customers as c', 'c.id', 's.customer_id')
    .where('s.status', 'completed')
    .where('p.tender', 'credit')
    .where('p.is_reversed', false)
    .groupBy('c.id', 'c.name', 'c.phone')
    .select('c.id', 'c.name', 'c.phone')
    .sum({ amount: 'p.amount' })
    .orderByRaw('SUM(p.amount) DESC')
    .limit(limit);
  const total = rows.reduce((sum, row: any) => sum + Number(row.amount ?? 0), 0);
  return { total, customers: rows };
}

export async function toolTopProducts(user: AuthUser, input: { period?: string; by?: 'revenue' | 'profit' | 'qty' }) {
  const range = resolveRange(period(input.period));
  if (input.by === 'profit') return { period: period(input.period), products: await getProductProfit(range, 10) };
  return { period: period(input.period), products: await getTopProducts(range, 10, input.by === 'qty' ? 'qty' : 'revenue') };
}

export async function toolLosses(user: AuthUser, input: { period?: string }) {
  const range = resolveRange(period(input.period));
  const losses = await getLossReport(range);
  const lossProducts = (await getProductProfit(range, 100)).filter((r: any) => Number(r.profit) < 0).slice(0, 15);
  return { period: period(input.period), losses, lossProducts };
}

export async function toolStockValuation() {
  return await getStockValuation();
}

export async function toolCustomers(input: { query?: string; limit?: number }) {
  const q = String(input.query ?? '').trim();
  const limit = Math.min(Math.max(Number(input.limit ?? 20), 1), 50);
  let query = db('customers').whereNull('deleted_at').select('id', 'name', 'phone', 'email', 'credit_limit', 'is_active').orderBy('name').limit(limit);
  if (q) query = query.where((b) => b.whereILike('name', `%${q}%`).orWhereILike('phone', `%${q}%`));
  return await query;
}

export async function toolRecentSales(input: { limit?: number }) {
  const limit = Math.min(Math.max(Number(input.limit ?? 10), 1), 30);
  return await db('sales')
    .where('status', 'completed')
    .select('id', 'receipt_no', 'subtotal', 'discount', 'total', 'sold_at', 'customer_name', 'user_name')
    .orderBy('sold_at', 'desc')
    .limit(limit);
}

export async function toolAlerts(user: AuthUser) {
  if (user.role !== 'owner') return { error: 'Only owner can view alerts' };
  return await getMonitoringAlerts();
}

export async function toolPurchases(input: { period?: string; limit?: number }) {
  const range = resolveRange(period(input.period));
  const report = await getPurchaseReport(range) as any;
  if (Array.isArray(report)) return report.slice(0, Math.min(Math.max(Number(input.limit ?? 20), 1), 50));
  const purchases = Array.isArray(report?.purchases) ? report.purchases : [];
  return { ...report, purchases: purchases.slice(0, Math.min(Math.max(Number(input.limit ?? 20), 1), 50)) };
}

export async function toolExpenses(input: { period?: string; limit?: number }) {
  const range = resolveRange(period(input.period));
  const rows = await db('expenses')
    .whereNull('deleted_at')
    .whereBetween('spent_at', [range.from, range.to])
    .select('id', 'category', 'description', 'amount', 'paid_via', 'spent_at')
    .orderBy('spent_at', 'desc')
    .limit(Math.min(Math.max(Number(input.limit ?? 20), 1), 50));
  const total = rows.reduce((sum: number, r: any) => sum + Number(r.amount ?? 0), 0);
  return { period: period(input.period), total, expenses: rows };
}

export async function toolEmployees(user: AuthUser) {
  if (user.role !== 'owner') return { error: 'Only owner can view employee details' };
  const users = await db('users').whereNull('deleted_at').select('id', 'name', 'email', 'role', 'is_active', 'last_login_at', 'phone').orderBy('name');
  return users;
}

