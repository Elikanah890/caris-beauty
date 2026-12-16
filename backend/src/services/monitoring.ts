import { db } from '../db';

export type AlertSeverity = 'critical' | 'warning' | 'info';

export interface MonitoringAlert {
  id: string;
  type: string;
  severity: AlertSeverity;
  title: string;
  message: string;
  entityType?: string;
  entityId?: string;
  actionHref?: string;
  data?: Record<string, unknown>;
}

const SEVERITY_ORDER: Record<AlertSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2
};

function tzs(value: number): string {
  return `TZS ${Math.round(Number.isFinite(value) ? value : 0).toLocaleString('en-US')}`;
}

function dateKey(value: unknown): string {
  const text = String(value ?? '');
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? text.slice(0, 10) : parsed.toISOString().slice(0, 10);
}

export async function getMonitoringAlerts(): Promise<{
  generatedAt: string;
  counts: Record<AlertSeverity, number>;
  alerts: MonitoringAlert[];
}> {
  const alerts: MonitoringAlert[] = [];

  // 1. Price anomalies
  const priceRows = (await db('products')
    .whereNull('deleted_at')
    .where('is_active', true)
    .where(function () {
      this.where('price_per_base', '<=', db.raw('cost_per_base')).orWhere('price_per_base', 0);
    })
    .select('id', 'name', 'price_per_base', 'cost_per_base')
    .orderBy('name')
    .limit(30)) as Array<{
    id: string;
    name: string;
    price_per_base: number;
    cost_per_base: number;
  }>;

  for (const product of priceRows) {
    const price = Number(product.price_per_base);
    const cost = Number(product.cost_per_base);
    if (price === 0) {
      alerts.push({
        id: `price-zero-${product.id}`,
        type: 'price_zero',
        severity: 'warning',
        title: 'Selling price is zero',
        message: `${product.name} has selling price TZS 0. Set a valid price before selling.`,
        entityType: 'product',
        entityId: product.id,
        actionHref: `/stock/${product.id}`
      });
    } else if (price < cost) {
      alerts.push({
        id: `price-below-cost-${product.id}`,
        type: 'price_below_cost',
        severity: 'critical',
        title: 'Selling below acquisition cost',
        message: `${product.name} sells at ${tzs(price)} but costs ${tzs(cost)}. Every sale makes a loss.`,
        entityType: 'product',
        entityId: product.id,
        actionHref: `/stock/${product.id}`,
        data: { price, cost }
      });
    } else if (price === cost) {
      alerts.push({
        id: `price-equals-cost-${product.id}`,
        type: 'price_equals_cost',
        severity: 'warning',
        title: 'Selling price equals cost',
        message: `${product.name} sells at the same price as its acquisition cost (${tzs(cost)}). There is no profit margin.`,
        entityType: 'product',
        entityId: product.id,
        actionHref: `/stock/${product.id}`,
        data: { price, cost }
      });
    }
  }

  // 2. Stock levels
  const stockSub = db('stock_movements')
    .select('product_id')
    .sum({ stock_base: 'qty_base' })
    .groupBy('product_id')
    .as('sm');
  const stockRows = (await db('products as p')
    .leftJoin(stockSub, 'sm.product_id', 'p.id')
    .whereNull('p.deleted_at')
    .where('p.is_active', true)
    .whereRaw('COALESCE(sm.stock_base, 0) <= p.reorder_level_base')
    .select(
      'p.id',
      'p.name',
      'p.reorder_level_base',
      db.raw('COALESCE(sm.stock_base, 0)::bigint as stock_base')
    )
    .orderBy('p.name')
    .limit(30)) as Array<{
    id: string;
    name: string;
    reorder_level_base: number;
    stock_base: number;
  }>;

  for (const product of stockRows) {
    const stock = Number(product.stock_base);
    const reorder = Number(product.reorder_level_base);
    if (stock <= 0) {
      alerts.push({
        id: `out-of-stock-${product.id}`,
        type: 'out_of_stock',
        severity: 'critical',
        title: 'Out of stock',
        message: `${product.name} is out of stock. Restock before the next sale.`,
        entityType: 'product',
        entityId: product.id,
        actionHref: '/stock?filter=out',
        data: { stock, reorder }
      });
    } else if (reorder > 0) {
      alerts.push({
        id: `low-stock-${product.id}`,
        type: 'low_stock',
        severity: 'warning',
        title: 'Low stock',
        message: `${product.name} has ${stock} left (reorder level ${reorder}). Consider restocking.`,
        entityType: 'product',
        entityId: product.id,
        actionHref: '/stock?filter=low',
        data: { stock, reorder }
      });
    }
  }

  // 3. Expiry
  const expiryRows = (await db('products')
    .whereNull('deleted_at')
    .where('is_active', true)
    .whereNotNull('expiry_date')
    .whereRaw("expiry_date <= ((now() AT TIME ZONE 'Africa/Dar_es_Salaam')::date + INTERVAL '7 days')")
    .select('id', 'name', 'expiry_date')
    .orderBy('expiry_date')
    .limit(30)) as Array<{ id: string; name: string; expiry_date: string }>;

  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  for (const product of expiryRows) {
    const key = dateKey(product.expiry_date);
    const expired = key < today;
    alerts.push({
      id: `expiry-${product.id}-${key}`,
      type: expired ? 'expired_product' : 'expiring_soon',
      severity: expired ? 'critical' : 'warning',
      title: expired ? 'Product expired' : 'Product expiring soon',
      message: expired
        ? `${product.name} expired on ${key}. Remove it from sellable stock.`
        : `${product.name} expires on ${key}. Plan a discount or return.`,
      entityType: 'product',
      entityId: product.id,
      actionHref: `/stock/${product.id}`,
      data: { expiryDate: key }
    });
  }

  // 4. Unusual purchase prices and quantity conversions
  const unusualPurchaseRows = (await db('purchase_items as pi')
    .join('purchases as p', 'p.id', 'pi.purchase_id')
    .join('products as pr', 'pr.id', 'pi.product_id')
    .where('p.status', 'received')
    .where('p.purchased_at', '>=', db.raw("now() - INTERVAL '30 days'"))
    .where('pr.cost_per_base', '>', 0)
    .whereRaw('pi.actual_cost_per_base > pr.cost_per_base * 1.5')
    .select(
      'pi.id',
      'pi.product_name',
      'pi.actual_cost_per_base',
      'pr.cost_per_base',
      'p.reference',
      'p.purchased_at'
    )
    .orderBy('p.purchased_at', 'desc')
    .limit(10)) as Array<{
    id: string;
    product_name: string;
    actual_cost_per_base: number;
    cost_per_base: number;
    reference: string | null;
    purchased_at: string;
  }>;

  for (const row of unusualPurchaseRows) {
    alerts.push({
      id: `unusual-purchase-${row.id}`,
      type: 'unusual_purchase_price',
      severity: 'warning',
      title: 'Unusual purchase price',
      message: `${row.product_name} was bought at ${tzs(Number(row.actual_cost_per_base))} per base, more than 50% above the current average cost (${tzs(Number(row.cost_per_base))}).`,
      entityType: 'purchase_item',
      entityId: row.id,
      actionHref: '/more/purchases',
      data: { reference: row.reference, purchasedAt: row.purchased_at }
    });
  }

  const conversionRows = (await db('purchase_items as pi')
    .join('purchases as p', 'p.id', 'pi.purchase_id')
    .where('p.status', 'received')
    .whereRaw('pi.qty_base <> ROUND(pi.qty * pi.factor)')
    .select('pi.id', 'pi.product_name', 'pi.qty', 'pi.factor', 'pi.qty_base')
    .limit(10)) as Array<{
    id: string;
    product_name: string;
    qty: number;
    factor: number;
    qty_base: number;
  }>;

  for (const row of conversionRows) {
    alerts.push({
      id: `conversion-${row.id}`,
      type: 'incorrect_unit_conversion',
      severity: 'critical',
      title: 'Incorrect quantity conversion',
      message: `${row.product_name} purchase quantity ${row.qty} × ${row.factor} does not match ${row.qty_base} base units.`,
      entityType: 'purchase_item',
      entityId: row.id,
      actionHref: '/more/purchases'
    });
  }

  const saleConversionRows = (await db('sale_items as si')
    .join('sales as s', 's.id', 'si.sale_id')
    .where('s.status', 'completed')
    .whereRaw('si.qty_base <> ROUND(si.qty * si.factor)')
    .select('si.id', 'si.product_name', 'si.qty', 'si.factor', 'si.qty_base', 's.receipt_no')
    .limit(10)) as Array<{
    id: string;
    product_name: string;
    qty: number;
    factor: number;
    qty_base: number;
    receipt_no: string;
  }>;

  for (const row of saleConversionRows) {
    alerts.push({
      id: `sale-conversion-${row.id}`,
      type: 'incorrect_unit_conversion',
      severity: 'critical',
      title: 'Incorrect sale quantity conversion',
      message: `${row.product_name} on ${row.receipt_no}: ${row.qty} × ${row.factor} does not match ${row.qty_base} base units.`,
      entityType: 'sale_item',
      entityId: row.id,
      actionHref: '/sales'
    });
  }

  // 5. Duplicate stock entries (same supplier/reference/total within 10 minutes)
  const duplicateResult = await db.raw(`
    SELECT p1.id, p1.reference, p1.total_cost, p1.purchased_at
    FROM purchases p1
    JOIN purchases p2 ON p1.id < p2.id
      AND COALESCE(p1.supplier_id::text, '') = COALESCE(p2.supplier_id::text, '')
      AND COALESCE(p1.reference, '') = COALESCE(p2.reference, '')
      AND p1.total_cost = p2.total_cost
      AND ABS(EXTRACT(EPOCH FROM (p1.purchased_at - p2.purchased_at))) < 600
    WHERE p1.status = 'received' AND p2.status = 'received'
      AND COALESCE(p1.reference, '') <> ''
    LIMIT 10
  `);
  const duplicateRows = (duplicateResult.rows ?? []) as Array<{
    id: string;
    reference: string | null;
    total_cost: number;
    purchased_at: string;
  }>;

  for (const row of duplicateRows) {
    alerts.push({
      id: `duplicate-purchase-${row.id}`,
      type: 'duplicate_stock_entry',
      severity: 'warning',
      title: 'Possible duplicate stock entry',
      message: `Purchase ${row.reference ?? row.id} (${tzs(Number(row.total_cost))}) was recorded twice within 10 minutes.`,
      entityType: 'purchase',
      entityId: row.id,
      actionHref: '/more/purchases'
    });
  }

  // 6. Suspicious stock adjustments
  const adjustmentRows = (await db('stock_movements as m')
    .leftJoin('products as p', 'p.id', 'm.product_id')
    .leftJoin('users as u', 'u.id', 'm.user_id')
    .where('m.movement_type', 'adjustment')
    .where('m.qty_base', '<', 0)
    .where('m.created_at', '>=', db.raw("now() - INTERVAL '30 days'"))
    .whereRaw('ABS(m.qty_base) * COALESCE(m.unit_cost, p.cost_per_base, 0) >= 50000')
    .select(
      'm.id',
      'm.qty_base',
      'm.reason',
      'm.note',
      'm.created_at',
      'p.name as product_name',
      'u.name as user_name'
    )
    .orderBy('m.created_at', 'desc')
    .limit(10)) as Array<{
    id: string;
    qty_base: number;
    reason: string | null;
    note: string | null;
    created_at: string;
    product_name: string | null;
    user_name: string | null;
  }>;

  for (const row of adjustmentRows) {
    alerts.push({
      id: `large-adjustment-${row.id}`,
      type: 'suspicious_stock_adjustment',
      severity: 'warning',
      title: 'Large stock adjustment',
      message: `${row.product_name ?? 'Product'} lost ${Math.abs(Number(row.qty_base))} base units (${row.reason ?? 'other'}) by ${row.user_name ?? 'System'}.`,
      entityType: 'stock_movement',
      entityId: row.id,
      actionHref: '/more/audit',
      data: { note: row.note, createdAt: row.created_at }
    });
  }

  // 7. Unusual employee activity: repeated voids and large discounts
  const voidRows = (await db('sales as s')
    .leftJoin('users as u', 'u.id', 's.user_id')
    .where('s.status', 'voided')
    .where('s.sold_at', '>=', db.raw("now() - INTERVAL '7 days'"))
    .groupBy('s.user_id', 'u.name')
    .havingRaw('COUNT(*) >= 3')
    .select('s.user_id', 'u.name as user_name', db.raw('COUNT(*)::int as void_count'))
    .limit(10)) as Array<{ user_id: string | null; user_name: string | null; void_count: number }>;

  for (const row of voidRows) {
    alerts.push({
      id: `employee-voids-${row.user_id ?? 'unknown'}`,
      type: 'unusual_employee_activity',
      severity: 'warning',
      title: 'Repeated sale voids',
      message: `${row.user_name ?? 'An employee'} voided ${row.void_count} sales in the last 7 days. Review the activity log.`,
      entityType: 'user',
      entityId: row.user_id ?? undefined,
      actionHref: '/more/audit'
    });
  }

  const discountRows = (await db('sales as s')
    .leftJoin('users as u', 'u.id', 's.user_id')
    .where('s.status', 'completed')
    .where('s.sold_at', '>=', db.raw("now() - INTERVAL '7 days'"))
    .where('s.subtotal', '>', 0)
    .whereRaw('s.discount::numeric / s.subtotal::numeric > 0.20')
    .select('s.id', 's.receipt_no', 's.subtotal', 's.discount', 'u.name as user_name')
    .orderBy('s.sold_at', 'desc')
    .limit(10)) as Array<{
    id: string;
    receipt_no: string;
    subtotal: number;
    discount: number;
    user_name: string | null;
  }>;

  for (const row of discountRows) {
    alerts.push({
      id: `large-discount-${row.id}`,
      type: 'unusual_employee_activity',
      severity: 'warning',
      title: 'Large discount on a sale',
      message: `${row.receipt_no} had a discount of ${tzs(Number(row.discount))} on ${tzs(Number(row.subtotal))} by ${row.user_name ?? 'an employee'}.`,
      entityType: 'sale',
      entityId: row.id,
      actionHref: '/sales'
    });
  }

  alerts.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.title.localeCompare(b.title)
  );

  const counts: Record<AlertSeverity, number> = { critical: 0, warning: 0, info: 0 };
  for (const alert of alerts) counts[alert.severity] += 1;

  return {
    generatedAt: new Date().toISOString(),
    counts,
    alerts: alerts.slice(0, 100)
  };
}
