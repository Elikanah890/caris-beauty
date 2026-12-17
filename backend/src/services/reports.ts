import type { Knex } from 'knex';
import { db } from '../db';
import { camelize } from '../lib/case';
import { dayRange, eatDateString, periodRange, type Period } from '../lib/time';

interface Range {
  from: Date;
  to: Date;
}

function completedSales(query: Knex.QueryBuilder, alias = 's') {
  query
    .where(`${alias}.status`, 'completed')
    .whereRaw(
      `EXISTS (SELECT 1 FROM payments p2 WHERE p2.sale_id = ${alias}.id AND p2.is_reversed = false)`
    );
  return query;
}

export function resolveRange(period: Period, from?: string, to?: string): Range {
  const range = periodRange(period, from, to);
  return { from: range.from, to: range.to };
}

export async function getSummary(range: Range) {
  const salesQuery = db('sales as s');
  completedSales(salesQuery);
  salesQuery.whereBetween('s.sold_at', [range.from, range.to]);
  const salesRow = (await salesQuery
    .select(
      db.raw('COUNT(*)::int as sale_count'),
      db.raw('COALESCE(SUM(s.subtotal), 0)::bigint as subtotal'),
      db.raw('COALESCE(SUM(s.discount), 0)::bigint as discount'),
      db.raw('COALESCE(SUM(s.total), 0)::bigint as sales')
    )
    .first()) as {
    sale_count: number;
    subtotal: number;
    discount: number;
    sales: number;
  };

  const cogsQuery = db('sale_items as si').join('sales as s', 's.id', 'si.sale_id');
  completedSales(cogsQuery);
  cogsQuery.whereBetween('s.sold_at', [range.from, range.to]);
  const cogsRow = (await cogsQuery
    .select(db.raw('COALESCE(SUM(ROUND(si.qty_base * si.cost_per_base)), 0)::bigint as cogs'))
    .first()) as { cogs: number };

  const expenseRow = (await db('expenses')
    .whereNull('deleted_at')
    .whereBetween('spent_at', [range.from, range.to])
    .sum({ expenses: 'amount' })
    .first()) as { expenses: string | null } | undefined;

  const tenderRows = (await db('payments as p')
    .join('sales as s', 's.id', 'p.sale_id')
    .where('p.is_reversed', false)
    .where('s.status', 'completed')
    .whereBetween('s.sold_at', [range.from, range.to])
    .groupBy('p.tender')
    .select('p.tender')
    .sum({ amount: 'p.amount' })) as Array<{ tender: string; amount: string }>;

  const lossRow = (await db('stock_movements')
    .where('movement_type', 'adjustment')
    .where('qty_base', '<', 0)
    .whereBetween('created_at', [range.from, range.to])
    .select(db.raw('COALESCE(SUM(ROUND(ABS(qty_base) * COALESCE(unit_cost, 0))), 0)::bigint as losses'))
    .first()) as { losses: string | number } | undefined;

  const returnRows = (await db('sale_returns')
    .whereBetween('created_at', [range.from, range.to])
    .select(
      db.raw('COUNT(*)::int as count'),
      db.raw('COALESCE(SUM(refund_amount), 0)::bigint as refund_total'),
      db.raw('COALESCE(SUM(CASE WHEN restocked THEN ROUND(qty_base * cost_per_base) ELSE 0 END), 0)::bigint as cogs_reversed')
    )
    .first()) as { count: number; refund_total: string | number; cogs_reversed: string | number } | undefined;

  const returnsCount = Number(returnRows?.count ?? 0);
  const returnsTotal = Number(returnRows?.refund_total ?? 0);
  const returnsCogsReversed = Number(returnRows?.cogs_reversed ?? 0);
  const grossSales = Number(salesRow?.sales ?? 0);
  const sales = grossSales - returnsTotal;
  const cogs = Math.max(0, Number(cogsRow?.cogs ?? 0) - returnsCogsReversed);
  const expenses = Number(expenseRow?.expenses ?? 0);
  const inventoryLosses = Number(lossRow?.losses ?? 0);
  const grossProfit = sales - cogs;

  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    sales,
    grossSales,
    returnsCount,
    returnsTotal,
    returnsCogsReversed,
    subtotal: Number(salesRow?.subtotal ?? 0),
    discount: Number(salesRow?.discount ?? 0),
    cogs,
    grossProfit,
    expenses,
    inventoryLosses,
    netProfit: grossProfit - expenses - inventoryLosses,
    saleCount: Number(salesRow?.sale_count ?? 0),
    averageSale: salesRow && salesRow.sale_count > 0 ? Math.round(sales / salesRow.sale_count) : 0,
    tenderBreakdown: Object.fromEntries(
      tenderRows.map((row) => [row.tender, Number(row.amount)])
    ) as Record<string, number>
  };
}

export async function getTopProducts(range: Range, limit: number, by: 'qty' | 'revenue'): Promise<Array<Record<string, unknown>>> {
  const query = db('sale_items as si')
    .join('sales as s', 's.id', 'si.sale_id')
    .where('s.status', 'completed')
    .whereBetween('s.sold_at', [range.from, range.to])
    .groupBy('si.product_id', 'si.product_name')
    .select(
      'si.product_id',
      db.raw('MAX(si.product_name) as product_name'),
      db.raw('COALESCE(SUM(si.qty_base), 0)::bigint as qty_base'),
      db.raw('COALESCE(SUM(si.line_total), 0)::bigint as revenue'),
      db.raw('COALESCE(SUM(si.profit), 0)::bigint as profit'),
      db.raw('COUNT(DISTINCT si.sale_id)::int as sale_count')
    )
    .limit(limit);
  query.orderBy(by === 'qty' ? 'qty_base' : 'revenue', 'desc');
  const rows = (await query) as Record<string, unknown>[];
  const mapped = rows.map((r) => camelize<Record<string, unknown>>(r));

  const returns = (await db('sale_returns')
    .whereBetween('created_at', [range.from, range.to])
    .groupBy('product_id')
    .select(
      'product_id',
      db.raw('COALESCE(SUM(qty_base), 0)::bigint as qty_base'),
      db.raw('COALESCE(SUM(refund_amount), 0)::bigint as revenue'),
      db.raw('COALESCE(SUM(CASE WHEN restocked THEN ROUND(qty_base * cost_per_base) ELSE 0 END), 0)::bigint as cogs')
    )) as Array<{ product_id: string | null; qty_base: number; revenue: number; cogs: number }>;
  const returnByProduct = new Map(returns.map((row) => [row.product_id, row]));
  for (const row of mapped) {
    const ret = returnByProduct.get((row.productId as string | null) ?? null);
    if (!ret) continue;
    row.qtyBase = Number(row.qtyBase ?? 0) - Number(ret.qty_base ?? 0);
    row.revenue = Number(row.revenue ?? 0) - Number(ret.revenue ?? 0);
    row.profit = Number(row.profit ?? 0) - (Number(ret.revenue ?? 0) - Number(ret.cogs ?? 0));
  }
  return mapped.filter((row) => Number(row.qtyBase ?? 0) > 0 || Number(row.revenue ?? 0) !== 0);
}

export async function getSlowMovers(range: Range, threshold: number) {
  const soldSub = db('sale_items as si')
    .join('sales as s', 's.id', 'si.sale_id')
    .where('s.status', 'completed')
    .whereBetween('s.sold_at', [range.from, range.to])
    .groupBy('si.product_id')
    .select('si.product_id')
    .sum({ sold_qty: 'si.qty_base' })
    .as('sold');

  const lastSoldSub = db('sale_items as si')
    .join('sales as s', 's.id', 'si.sale_id')
    .where('s.status', 'completed')
    .groupBy('si.product_id')
    .select('si.product_id')
    .max({ last_sold_at: 's.sold_at' })
    .as('last');

  const stockSub = db('stock_movements')
    .select('product_id')
    .sum({ stock_base: 'qty_base' })
    .groupBy('product_id')
    .as('sm');

  const rows = (await db('products as p')
    .leftJoin(soldSub, 'sold.product_id', 'p.id')
    .leftJoin(lastSoldSub, 'last.product_id', 'p.id')
    .leftJoin(stockSub, 'sm.product_id', 'p.id')
    .whereNull('p.deleted_at')
    .where('p.is_active', true)
    .whereRaw('COALESCE(sold.sold_qty, 0) <= ?', [threshold])
    .select(
      'p.id',
      'p.name',
      db.raw('COALESCE(sold.sold_qty, 0)::bigint as sold_qty'),
      'last.last_sold_at',
      db.raw('COALESCE(sm.stock_base, 0)::bigint as stock_base')
    )
    .orderBy('p.name')
    .limit(100)) as Record<string, unknown>[];
  return rows.map((r) => camelize(r));
}

export async function getStaffPerformance(range: Range) {
  const users = (await db('users')
    .whereNull('deleted_at')
    .select('id', 'name', 'role')
    .orderBy('name')) as Array<{ id: string; name: string; role: string }>;

  const stats = (await db('sales')
    .whereBetween('sold_at', [range.from, range.to])
    .groupBy('user_id')
    .select(
      'user_id',
      db.raw("COUNT(*) FILTER (WHERE status = 'completed')::int as sale_count"),
      db.raw("COALESCE(SUM(total) FILTER (WHERE status = 'completed'), 0)::bigint as revenue"),
      db.raw("COUNT(*) FILTER (WHERE status = 'voided')::int as void_count"),
      db.raw("COALESCE(SUM(discount) FILTER (WHERE status = 'completed'), 0)::bigint as discount")
    )) as Array<{
    user_id: string | null;
    sale_count: number;
    revenue: number;
    void_count: number;
    discount: number;
  }>;
  const byUser = new Map(stats.map((s) => [s.user_id, s]));

  return users
    .map((u) => {
      const s = byUser.get(u.id);
      return {
        id: u.id,
        name: u.name,
        role: u.role,
        saleCount: Number(s?.sale_count ?? 0),
        revenue: Number(s?.revenue ?? 0),
        voidCount: Number(s?.void_count ?? 0),
        discount: Number(s?.discount ?? 0)
      };
    })
    .sort((a, b) => b.revenue - a.revenue);
}

export async function getShrinkage(range: Range) {
  const rows = (await db('stock_movements')
    .where('movement_type', 'adjustment')
    .whereBetween('created_at', [range.from, range.to])
    .groupBy('reason')
    .select(
      'reason',
      db.raw('COUNT(*)::int as count'),
      db.raw('COALESCE(SUM(qty_base), 0)::bigint as qty_base'),
      db.raw('COALESCE(SUM(ROUND(qty_base * COALESCE(unit_cost, 0))), 0)::bigint as value')
    )) as Array<{ reason: string; count: number; qty_base: number; value: number }>;
  return rows.map((r) => ({
    reason: r.reason,
    count: Number(r.count),
    qtyBase: Number(r.qty_base),
    value: Number(r.value)
  }));
}

export async function getCloseDay(date: string) {
  const range = dayRange(date);
  const summary = await getSummary({ from: range.from, to: range.to });
  const top = await getTopProducts({ from: range.from, to: range.to }, 3, 'revenue');

  const voidRow = (await db('sales')
    .where('status', 'voided')
    .whereBetween('sold_at', [range.from, range.to])
    .count<{ count: string }[]>({ count: '*' })
    .first()) as { count: string } | undefined;

  const credit = summary.tenderBreakdown.credit ?? 0;
  const cash = summary.tenderBreakdown.cash ?? 0;

  return {
    date,
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    sales: summary.sales,
    cogs: summary.cogs,
    grossProfit: summary.grossProfit,
    expenses: summary.expenses,
    netProfit: summary.netProfit,
    saleCount: summary.saleCount,
    averageSale: summary.averageSale,
    tenderBreakdown: summary.tenderBreakdown,
    cashExpected: cash,
    creditGiven: credit,
    voidCount: Number(voidRow?.count ?? 0),
    topProducts: top
  };
}

export async function getInsights(range: Range) {
  const summary = await getSummary(range);
  const insights: Array<{
    id: string;
    severity: 'info' | 'warn' | 'danger';
    message: string;
    cta?: string;
  }> = [];

  if (summary.saleCount === 0) {
    insights.push({
      id: 'no-sales',
      severity: 'warn',
      message: 'No sales recorded for this period yet.',
      cta: 'Open Sell'
    });
    return insights;
  }

  const top = await getTopProducts(range, 1, 'qty');
  if (top[0]) {
    insights.push({
      id: 'top-seller',
      severity: 'info',
      message: `${top[0].productName} is your top seller — ${top[0].qtyBase} units.`,
      cta: 'View reports'
    });
  }

  const tender = summary.tenderBreakdown;
  const mobile = (tender.mpesa ?? 0) + (tender.tigopesa ?? 0) + (tender.airtel ?? 0);
  if (summary.sales > 0 && mobile / summary.sales > 0.35) {
    insights.push({
      id: 'tender-shift',
      severity: 'info',
      message: `Mobile money is ${Math.round((mobile / summary.sales) * 100)}% of sales this period.`
    });
  }

  const slow = await getSlowMovers(range, 0);
  if (slow.length > 0) {
    insights.push({
      id: 'slow-movers',
      severity: 'warn',
      message: `${slow.length} product${slow.length === 1 ? '' : 's'} had no sales this period.`,
      cta: 'Review stock'
    });
  }

  const lowStock = (await db('products as p')
    .leftJoin(
      db('stock_movements').select('product_id').sum({ stock_base: 'qty_base' }).groupBy('product_id').as('sm'),
      'sm.product_id',
      'p.id'
    )
    .whereNull('p.deleted_at')
    .where('p.is_active', true)
    .whereRaw('COALESCE(sm.stock_base, 0) <= p.reorder_level_base')
    .count<{ count: string }[]>({ count: '*' })
    .first()) as { count: string } | undefined;
  const lowCount = Number(lowStock?.count ?? 0);
  if (lowCount > 0) {
    insights.push({
      id: 'low-stock',
      severity: lowCount >= 5 ? 'danger' : 'warn',
      message: `${lowCount} product${lowCount === 1 ? ' is' : 's are'} at or below the reorder level.`,
      cta: 'Stock in'
    });
  }

  const expiring = (await db('products')
    .whereNull('deleted_at')
    .where('is_active', true)
    .whereNotNull('expiry_date')
    .whereRaw("expiry_date <= (CURRENT_DATE + INTERVAL '7 days')")
    .count<{ count: string }[]>({ count: '*' })
    .first()) as { count: string } | undefined;
  const expCount = Number(expiring?.count ?? 0);
  if (expCount > 0) {
    insights.push({
      id: 'expiring',
      severity: 'danger',
      message: `${expCount} product${expCount === 1 ? '' : 's'} expire within 7 days.`,
      cta: 'Review'
    });
  }

  if (summary.netProfit < 0) {
    insights.push({
      id: 'negative-profit',
      severity: 'danger',
      message: 'Expenses are higher than gross profit for this period.',
      cta: 'View expenses'
    });
  }

  return insights;
}

export async function efdCsv(range: Range): Promise<string> {
  const business = (await db('business').first()) as Record<string, unknown> | undefined;
  const rows = (await db('sale_items as si')
    .join('sales as s', 's.id', 'si.sale_id')
    .leftJoin('customers as c', 'c.id', 's.customer_id')
    .where('s.status', 'completed')
    .whereBetween('s.sold_at', [range.from, range.to])
    .select(
      's.receipt_no',
      's.sold_at',
      'si.product_name',
      'si.qty',
      'si.unit_symbol',
      'si.price_per_unit',
      'si.line_total',
      'c.name as customer_name'
    )
    .orderBy('s.sold_at')) as Record<string, unknown>[];

  const escape = (value: unknown) => {
    const str = value === null || value === undefined ? '' : String(value);
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const tin = (business?.tin as string | undefined) ?? '';
  const header = [
    'RECEIPT_NO',
    'DATE',
    'TIME',
    'TIN',
    'CUSTOMER',
    'ITEM',
    'QTY',
    'UNIT',
    'UNIT_PRICE_TZS',
    'LINE_TOTAL_TZS'
  ].join(',');

  const lines = rows.map((r) => {
    const soldAt = new Date(r.sold_at as string);
    return [
      escape(r.receipt_no),
      eatDateString(soldAt),
      new Date(soldAt.getTime() + 3 * 3600_000).toISOString().slice(11, 19),
      escape(tin),
      escape(r.customer_name ?? 'Walk-in'),
      escape(r.product_name),
      escape(Number(r.qty)),
      escape(r.unit_symbol),
      escape(r.price_per_unit),
      escape(r.line_total)
    ].join(',');
  });

  return [header, ...lines].join('\n');
}

export interface ProductProfitRow {
  productId: string | null;
  productName: string;
  qtyBase: number;
  revenue: number;
  cogs: number;
  profit: number;
  saleCount: number;
}

export async function getProductProfit(range: Range, limit = 100): Promise<ProductProfitRow[]> {
  const query = db('sale_items as si').join('sales as s', 's.id', 'si.sale_id');
  completedSales(query);
  query.whereBetween('s.sold_at', [range.from, range.to]);
  const rows = (await query
    .groupBy('si.product_id', 'si.product_name')
    .select(
      'si.product_id',
      db.raw('MAX(si.product_name) as product_name'),
      db.raw('COALESCE(SUM(si.qty_base), 0)::bigint as qty_base'),
      db.raw('COALESCE(SUM(si.line_total), 0)::bigint as revenue'),
      db.raw('COALESCE(SUM(ROUND(si.qty_base * si.cost_per_base)), 0)::bigint as cogs'),
      db.raw('COUNT(DISTINCT si.sale_id)::int as sale_count')
    )) as Record<string, unknown>[];

  const groups = new Map<string, ProductProfitRow>();
  for (const row of rows) {
    const key = (row.product_id as string | null) ?? `name:${String(row.product_name ?? '')}`;
    groups.set(key, {
      productId: (row.product_id as string | null) ?? null,
      productName: String(row.product_name ?? ''),
      qtyBase: Number(row.qty_base ?? 0),
      revenue: Number(row.revenue ?? 0),
      cogs: Number(row.cogs ?? 0),
      profit: 0,
      saleCount: Number(row.sale_count ?? 0)
    });
  }

  const returns = (await db('sale_returns')
    .whereBetween('created_at', [range.from, range.to])
    .groupBy('product_id', 'product_name')
    .select(
      'product_id',
      db.raw('MAX(product_name) as product_name'),
      db.raw('COALESCE(SUM(qty_base), 0)::bigint as qty_base'),
      db.raw('COALESCE(SUM(refund_amount), 0)::bigint as revenue'),
      db.raw('COALESCE(SUM(CASE WHEN restocked THEN ROUND(qty_base * cost_per_base) ELSE 0 END), 0)::bigint as cogs')
    )) as Record<string, unknown>[];

  for (const row of returns) {
    const productId = (row.product_id as string | null) ?? null;
    const productName = String(row.product_name ?? '');
    const key = productId ?? `name:${productName}`;
    const group = groups.get(key) ?? {
      productId,
      productName,
      qtyBase: 0,
      revenue: 0,
      cogs: 0,
      profit: 0,
      saleCount: 0
    };
    group.qtyBase -= Number(row.qty_base ?? 0);
    group.revenue -= Number(row.revenue ?? 0);
    group.cogs -= Number(row.cogs ?? 0);
    groups.set(key, group);
  }

  return [...groups.values()]
    .map((row) => ({
      ...row,
      cogs: Math.max(0, row.cogs),
      profit: row.revenue - Math.max(0, row.cogs)
    }))
    .sort((a, b) => b.profit - a.profit)
    .slice(0, limit);
}

export async function getStockValuation() {
  const stockSub = db('stock_movements')
    .select('product_id')
    .sum({ stock_base: 'qty_base' })
    .groupBy('product_id')
    .as('sm');
  const rows = (await db('products as p')
    .leftJoin('units as u', 'u.id', 'p.base_unit_id')
    .leftJoin('categories as c', 'c.id', 'p.category_id')
    .leftJoin(stockSub, 'sm.product_id', 'p.id')
    // Goods tracked in grams or millilitres are priced per kilogram or litre.
    .leftJoin(
      db('product_units as pu')
        .join('units as bulk', 'bulk.id', 'pu.unit_id')
        .whereIn('bulk.name', ['kilogram', 'litre'])
        .whereNotNull('pu.price_override')
        .select('pu.product_id', db.raw('pu.price_override::numeric / pu.factor as price'))
        .as('bulk_price'),
      (join) => {
        join.on('bulk_price.product_id', 'p.id').andOnIn('u.name', ['gram', 'millilitre']);
      }
    )
    .whereNull('p.deleted_at')
    .where('p.is_active', true)
    .select(
      'p.id',
      'p.name',
      'p.sku',
      'p.segment',
      'p.variant',
      'p.cost_per_base',
      db.raw('COALESCE(bulk_price.price, p.price_per_base) as price_per_base'),
      'p.reorder_level_base',
      db.raw('u.symbol as base_unit_symbol'),
      db.raw('c.name as category_name'),
      db.raw('COALESCE(sm.stock_base, 0)::bigint as stock_base')
    )
    .orderBy('p.name')) as Record<string, unknown>[];

  const products = rows.map((row) => {
    const stock = Number(row.stock_base ?? 0);
    const cost = Number(row.cost_per_base ?? 0);
    const price = Number(row.price_per_base ?? 0);
    return {
      ...camelize<Record<string, unknown>>(row),
      stockBase: stock,
      stockValue: Math.round(Math.max(0, stock) * cost),
      retailValue: Math.round(Math.max(0, stock) * price),
      potentialProfit: Math.round(Math.max(0, stock) * Math.max(0, price - cost))
    };
  });

  const totals = products.reduce(
    (sum, product) => ({
      products: sum.products + 1,
      stockValue: sum.stockValue + Number(product.stockValue),
      retailValue: sum.retailValue + Number(product.retailValue),
      potentialProfit: sum.potentialProfit + Number(product.potentialProfit)
    }),
    { products: 0, stockValue: 0, retailValue: 0, potentialProfit: 0 }
  );

  return { generatedAt: new Date().toISOString(), totals, products };
}

export async function getPurchaseReport(range: Range) {
  const rows = (await db('purchases as p')
    .leftJoin('suppliers as s', 's.id', 'p.supplier_id')
    .where('p.status', 'received')
    .whereBetween('p.purchased_at', [range.from, range.to])
    .select(
      'p.id',
      'p.total_cost',
      'p.discount',
      'p.transport_cost',
      'p.loading_cost',
      'p.other_cost',
      'p.extra_cost_total',
      'p.paid_via',
      'p.amount_paid',
      'p.purchased_at',
      'p.reference',
      's.name as supplier_name',
      db.raw(
        '(SELECT COALESCE(SUM(credit_amount), 0) FROM purchase_returns pr WHERE pr.purchase_id = p.id) as returned'
      )
    )
    .orderBy('p.purchased_at', 'desc')) as Record<string, unknown>[];

  const summary = rows.reduce<{
    purchaseCount: number;
    goodsCost: number;
    discount: number;
    transportCost: number;
    loadingCost: number;
    otherCost: number;
    extraCostTotal: number;
  }>(
    (sum, row) => ({
      purchaseCount: sum.purchaseCount + 1,
      goodsCost: sum.goodsCost + Number(row.total_cost ?? 0),
      discount: sum.discount + Number(row.discount ?? 0),
      transportCost: sum.transportCost + Number(row.transport_cost ?? 0),
      loadingCost: sum.loadingCost + Number(row.loading_cost ?? 0),
      otherCost: sum.otherCost + Number(row.other_cost ?? 0),
      extraCostTotal: sum.extraCostTotal + Number(row.extra_cost_total ?? 0)
    }),
    {
      purchaseCount: 0,
      goodsCost: 0,
      discount: 0,
      transportCost: 0,
      loadingCost: 0,
      otherCost: 0,
      extraCostTotal: 0
    }
  );

  const returnRow = (await db('purchase_returns')
    .whereBetween('created_at', [range.from, range.to])
    .select(
      db.raw('COUNT(*)::int as count'),
      db.raw('COALESCE(SUM(credit_amount), 0)::bigint as total')
    )
    .first()) as { count: number; total: string | number } | undefined;
  const returnsCount = Number(returnRow?.count ?? 0);
  const returnsTotal = Number(returnRow?.total ?? 0);

  const bySupplier = new Map<
    string,
    { supplier: string; purchases: number; landedCost: number; amountPaid: number; outstanding: number }
  >();
  for (const row of rows) {
    const key = (row.supplier_name as string) ?? 'No supplier';
    const group = bySupplier.get(key) ?? {
      supplier: key,
      purchases: 0,
      landedCost: 0,
      amountPaid: 0,
      outstanding: 0
    };
    const landed =
      Number(row.total_cost ?? 0) + Number(row.extra_cost_total ?? 0) - Number(row.discount ?? 0);
    const paid = Number(row.amount_paid ?? 0);
    group.purchases += 1;
    group.landedCost += landed;
    group.amountPaid += paid;
    // Without a payment method the payment was never recorded, so nothing is
    // known to be owed (older purchases and quick stock-ins).
    if (row.paid_via) group.outstanding += Math.max(0, landed - Number(row.returned ?? 0) - paid);
    bySupplier.set(key, group);
  }

  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    ...summary,
    landedCost: Math.max(0, summary.goodsCost + summary.extraCostTotal - summary.discount),
    returnsCount,
    returnsTotal,
    outstanding: [...bySupplier.values()].reduce((sum, row) => sum + row.outstanding, 0),
    netLandedCost: Math.max(0, summary.goodsCost + summary.extraCostTotal - summary.discount - returnsTotal),
    bySupplier: [...bySupplier.values()].sort((a, b) => b.landedCost - a.landedCost)
  };
}

export async function getLossReport(range: Range) {
  const rows = (await db('stock_movements as m')
    .leftJoin('products as p', 'p.id', 'm.product_id')
    .where('m.movement_type', 'adjustment')
    .where('m.qty_base', '<', 0)
    .whereBetween('m.created_at', [range.from, range.to])
    .groupBy('m.reason')
    .select(
      'm.reason',
      'm.reason as reason_key',
      db.raw('COUNT(*)::int as count'),
      db.raw('COALESCE(SUM(ABS(m.qty_base)), 0)::bigint as qty_base'),
      db.raw('COALESCE(SUM(ROUND(ABS(m.qty_base) * COALESCE(m.unit_cost, 0))), 0)::bigint as value')
    )) as Array<{ reason: string | null; count: number; qty_base: number; value: number }>;

  const byReason = rows.map((row) => ({
    reason: row.reason ?? 'other',
    count: Number(row.count),
    qtyBase: Number(row.qty_base),
    value: Number(row.value)
  }));
  const totalLossValue = byReason.reduce((sum, row) => sum + row.value, 0);

  const voidRow = (await db('sales')
    .where('status', 'voided')
    .whereBetween('sold_at', [range.from, range.to])
    .select(db.raw('COUNT(*)::int as count'), db.raw('COALESCE(SUM(total), 0)::bigint as total'))
    .first()) as { count: number; total: string | number } | undefined;

  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    totalLossValue,
    byReason,
    voidedSales: {
      count: Number(voidRow?.count ?? 0),
      total: Number(voidRow?.total ?? 0)
    }
  };
}


const ACCOUNT_KEYS = ['cash', 'mpesa', 'tigopesa', 'airtel', 'bank'] as const;

const ACCOUNT_LABELS: Record<(typeof ACCOUNT_KEYS)[number], string> = {
  cash: 'Cash',
  mpesa: 'M-Pesa',
  tigopesa: 'Tigo Pesa',
  airtel: 'Airtel Money',
  bank: 'Bank'
};

export async function getAccountBalances() {
  const inflowRows = (await db('payments as p')
    .join('sales as s', 's.id', 'p.sale_id')
    .where('s.status', 'completed')
    .where('p.is_reversed', false)
    .whereIn('p.tender', ACCOUNT_KEYS as unknown as string[])
    .groupBy('p.tender')
    .select('p.tender')
    .sum({ amount: 'p.amount' })) as Array<{ tender: string; amount: string | number }>;

  const expenseRows = (await db('expenses')
    .whereNull('deleted_at')
    .whereIn('paid_via', ACCOUNT_KEYS as unknown as string[])
    .groupBy('paid_via')
    .select('paid_via')
    .sum({ amount: 'amount' })) as Array<{ paid_via: string; amount: string | number }>;

  const purchaseRows = (await db('purchases')
    .where('status', 'received')
    .whereNotNull('paid_via')
    .whereIn('paid_via', ACCOUNT_KEYS as unknown as string[])
    .where('amount_paid', '>', 0)
    .groupBy('paid_via')
    .select('paid_via')
    .sum({ amount: 'amount_paid' })) as Array<{ paid_via: string; amount: string | number }>;

  const refundRows = (await db('sale_returns')
    .groupBy('refund_via')
    .select('refund_via')
    .sum({ amount: 'refund_amount' })) as Array<{ refund_via: string; amount: string | number }>;

  const creditRow = (await db('payments as p')
    .join('sales as s', 's.id', 'p.sale_id')
    .where('s.status', 'completed')
    .where('p.is_reversed', false)
    .where('p.tender', 'credit')
    .sum({ amount: 'p.amount' })
    .first()) as { amount: string | number | null } | undefined;

  const inflowBy = new Map(inflowRows.map((row) => [row.tender, Number(row.amount ?? 0)]));
  const expenseBy = new Map(expenseRows.map((row) => [row.paid_via, Number(row.amount ?? 0)]));
  const purchaseBy = new Map(purchaseRows.map((row) => [row.paid_via, Number(row.amount ?? 0)]));
  const refundBy = new Map(refundRows.map((row) => [row.refund_via, Number(row.amount ?? 0)]));

  const accounts = ACCOUNT_KEYS.map((account) => {
    const inflows = inflowBy.get(account) ?? 0;
    const expenseOutflows = expenseBy.get(account) ?? 0;
    const purchaseOutflows = purchaseBy.get(account) ?? 0;
    const refundOutflows = refundBy.get(account) ?? 0;
    const outflows = expenseOutflows + purchaseOutflows + refundOutflows;
    return {
      account,
      label: ACCOUNT_LABELS[account],
      inflows,
      outflows,
      expenseOutflows,
      purchaseOutflows,
      refundOutflows,
      net: inflows - outflows
    };
  });

  const totals = accounts.reduce(
    (sum, row) => ({
      inflows: sum.inflows + row.inflows,
      outflows: sum.outflows + row.outflows,
      net: sum.net + row.net
    }),
    { inflows: 0, outflows: 0, net: 0 }
  );

  return {
    generatedAt: new Date().toISOString(),
    accounts,
    totals,
    receivables: Number(creditRow?.amount ?? 0),
    note: 'Balances track cash movement (sales inflows minus expenses and paid purchases). They are separate from profit.'
  };
}
