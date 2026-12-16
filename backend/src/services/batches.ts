import type { Db } from '../db';
import { camelize } from '../lib/case';
import { uuid } from '../lib/ids';

export async function consumeBatches(
  trx: Db,
  input: { saleId: string; saleItemId: string; productId: string; qtyBase: number }
): Promise<void> {
  let remaining = Math.max(0, Math.round(input.qtyBase));
  if (remaining <= 0) return;

  const batches = (await trx('purchase_batches')
    .where({ product_id: input.productId })
    .where('qty_remaining_base', '>', 0)
    .orderBy('purchased_at', 'asc')
    .orderBy('created_at', 'asc')
    .forUpdate()
    .select('id', 'qty_remaining_base')) as Array<{ id: string; qty_remaining_base: number }>;

  for (const batch of batches) {
    if (remaining <= 0) break;
    const available = Number(batch.qty_remaining_base);
    const take = Math.min(available, remaining);
    if (take <= 0) continue;
    await trx('purchase_batches')
      .where({ id: batch.id })
      .update({ qty_remaining_base: available - take, updated_at: trx.fn.now() });
    await trx('sale_batch_allocations').insert({
      id: uuid(),
      sale_id: input.saleId,
      sale_item_id: input.saleItemId,
      batch_id: batch.id,
      product_id: input.productId,
      qty_base: take
    });
    remaining -= take;
  }
}

export async function restoreSaleBatches(trx: Db, saleId: string): Promise<void> {
  const allocations = (await trx('sale_batch_allocations')
    .where({ sale_id: saleId })
    .forUpdate()
    .select('id', 'batch_id', 'qty_base')) as Array<{
    id: string;
    batch_id: string;
    qty_base: number;
  }>;
  for (const allocation of allocations) {
    await trx('purchase_batches')
      .where({ id: allocation.batch_id })
      .update({
        qty_remaining_base: trx.raw('qty_remaining_base + ?', [Number(allocation.qty_base)]),
        updated_at: trx.fn.now()
      });
  }
  if (allocations.length > 0) {
    await trx('sale_batch_allocations').where({ sale_id: saleId }).delete();
  }
}

export async function listProductBatches(trx: Db, productId: string) {
  const rows = (await trx('purchase_batches as b')
    .leftJoin('suppliers as s', 's.id', 'b.supplier_id')
    .leftJoin('purchases as p', 'p.id', 'b.purchase_id')
    .where('b.product_id', productId)
    .select(
      'b.*',
      's.name as supplier_name',
      'p.reference as purchase_reference'
    )
    .orderBy('b.purchased_at', 'desc')
    .orderBy('b.created_at', 'desc')
    .limit(100)) as Record<string, unknown>[];
  return rows.map((row) => camelize(row));
}
