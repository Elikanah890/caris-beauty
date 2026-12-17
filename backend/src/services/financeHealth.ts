import { db } from '../db';

export type HealthSeverity = 'critical' | 'warning' | 'info';

export interface FinanceHealthCheck {
  key: string;
  label: string;
  count: number;
  severity: HealthSeverity;
  ok: boolean;
  detail?: string;
}

export async function getFinanceHealth() {
  const checks: FinanceHealthCheck[] = [];

  const negativeStock = (await db('stock_movements')
    .select('product_id')
    .sum({ stock_base: 'qty_base' })
    .groupBy('product_id')
    .havingRaw('SUM(qty_base) < 0')) as Array<{ product_id: string; stock_base: number }>;
  checks.push({
    key: 'negative_stock',
    label: 'Products with negative stock',
    count: negativeStock.length,
    severity: 'critical',
    ok: negativeStock.length === 0,
    detail: 'Stock movements must never leave a product below zero.'
  });

  const missingBatches = (await db('purchase_items as pi')
    .join('purchases as p', 'p.id', 'pi.purchase_id')
    .leftJoin('purchase_batches as b', 'b.purchase_item_id', 'pi.id')
    .where('p.status', 'received')
    .whereNull('b.id')
    .count<{ count: string }[]>({ count: '*' })
    .first()) as { count: string } | undefined;
  checks.push({
    key: 'missing_batches',
    label: 'Received purchase items without a batch',
    count: Number(missingBatches?.count ?? 0),
    severity: 'warning',
    ok: Number(missingBatches?.count ?? 0) === 0,
    detail: 'Run the batch backfill script for historical purchases.'
  });

  const allocationMismatch = (await db('purchases as p')
    .where('p.status', 'received')
    .leftJoin(
      db('purchase_items').select('purchase_id').sum({ extras: 'allocated_extra_cost' }).groupBy('purchase_id').as('pi'),
      'pi.purchase_id',
      'p.id'
    )
    .whereRaw('COALESCE(pi.extras, 0) <> p.extra_cost_total')
    .count<{ count: string }[]>({ count: '*' })
    .first()) as { count: string } | undefined;
  checks.push({
    key: 'extra_allocation_mismatch',
    label: 'Purchases where allocated extras do not equal extra costs',
    count: Number(allocationMismatch?.count ?? 0),
    severity: 'critical',
    ok: Number(allocationMismatch?.count ?? 0) === 0
  });

  const landedMismatch = (await db('purchases as p')
    .where('p.status', 'received')
    .leftJoin(
      db('purchase_items').select('purchase_id').sum({ actual: 'actual_line_total' }).groupBy('purchase_id').as('pi'),
      'pi.purchase_id',
      'p.id'
    )
    .whereRaw('COALESCE(pi.actual, p.total_cost) <> GREATEST(0, p.total_cost + p.extra_cost_total - p.discount)')
    .count<{ count: string }[]>({ count: '*' })
    .first()) as { count: string } | undefined;
  checks.push({
    key: 'landed_total_mismatch',
    label: 'Purchases where line actual totals do not equal landed cost',
    count: Number(landedMismatch?.count ?? 0),
    severity: 'critical',
    ok: Number(landedMismatch?.count ?? 0) === 0
  });

  const batchStockMismatch = (await db('products as p')
    .leftJoin(
      db('stock_movements').select('product_id').sum({ stock: 'qty_base' }).groupBy('product_id').as('sm'),
      'sm.product_id',
      'p.id'
    )
    .leftJoin(
      db('purchase_batches').select('product_id').sum({ remaining: 'qty_remaining_base' }).groupBy('product_id').as('pb'),
      'pb.product_id',
      'p.id'
    )
    .whereNull('p.deleted_at')
    .whereRaw('COALESCE(pb.remaining, 0) > 0')
    .whereRaw('COALESCE(pb.remaining, 0) <> COALESCE(sm.stock, 0)')
    .count<{ count: string }[]>({ count: '*' })
    .first()) as { count: string } | undefined;
  checks.push({
    key: 'batch_stock_mismatch',
    label: 'Products where batch remaining does not equal stock',
    count: Number(batchStockMismatch?.count ?? 0),
    severity: 'warning',
    ok: Number(batchStockMismatch?.count ?? 0) === 0,
    detail: 'Older stock may not have batches yet; check after backfill.'
  });

  const saleReturnOver = (await db('sale_items as si')
    .join('sale_returns as sr', 'sr.sale_item_id', 'si.id')
    .groupBy('si.id', 'si.qty_base')
    .havingRaw('SUM(sr.qty_base) > si.qty_base')
    .select('si.id')) as Array<{ id: string }>;
  checks.push({
    key: 'sale_return_exceeds_sold',
    label: 'Sale items returned more than sold',
    count: saleReturnOver.length,
    severity: 'critical',
    ok: saleReturnOver.length === 0
  });

  const duplicateBatches = (await db('purchase_batches')
    .whereNotNull('purchase_item_id')
    .groupBy('purchase_item_id')
    .havingRaw('COUNT(*) > 1')
    .select('purchase_item_id')) as Array<{ purchase_item_id: string }>;
  checks.push({
    key: 'duplicate_batches',
    label: 'Purchase items with more than one batch',
    count: duplicateBatches.length,
    severity: 'warning',
    ok: duplicateBatches.length === 0
  });

  const criticalCount = checks.filter((check) => !check.ok && check.severity === 'critical').length;

  return {
    generatedAt: new Date().toISOString(),
    ok: criticalCount === 0,
    criticalCount,
    warningCount: checks.filter((check) => !check.ok && check.severity !== 'critical').length,
    checks
  };
}
