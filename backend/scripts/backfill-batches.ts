import { db } from '../src/db';
import { uuid } from '../src/lib/ids';

async function main() {
  const missing = (await db('purchase_items as pi')
    .join('purchases as p', 'p.id', 'pi.purchase_id')
    .leftJoin('purchase_batches as b', 'b.purchase_item_id', 'pi.id')
    .where('p.status', 'received')
    .whereNull('b.id')
    .select(
      'pi.id',
      'pi.purchase_id',
      'pi.product_id',
      'pi.product_name',
      'pi.qty_base',
      'pi.cost_per_base',
      'pi.actual_cost_per_base',
      'pi.created_at',
      'p.reference',
      'p.purchased_at',
      'p.supplier_id'
    )
    .orderBy('p.purchased_at', 'asc')
    .orderBy('pi.created_at', 'asc')) as Array<{
    id: string;
    purchase_id: string;
    product_id: string | null;
    product_name: string;
    qty_base: number;
    cost_per_base: number;
    actual_cost_per_base: number | null;
    created_at: string;
    reference: string | null;
    purchased_at: string;
    supplier_id: string | null;
  }>;

  if (missing.length === 0) {
    console.log('No missing purchase batches.');
    await db.destroy();
    return;
  }

  const purchaseBatchCount = new Map<string, number>();
  const createdByProduct = new Map<string, Array<{ id: string; purchasedAt: string; qty: number }>>();
  const batchRows: Array<Record<string, unknown>> = [];

  for (const item of missing) {
    if (!item.product_id) continue;
    const count = (purchaseBatchCount.get(item.purchase_id) ?? 0) + 1;
    purchaseBatchCount.set(item.purchase_id, count);
    const batchId = uuid();
    const batchNo = item.reference?.trim()
      ? `${item.reference.trim()}-${count}`
      : `B-${item.purchase_id.slice(0, 8)}-${count}`;
    const unitCost = Number(item.actual_cost_per_base ?? item.cost_per_base ?? 0);
    batchRows.push({
      id: batchId,
      product_id: item.product_id,
      purchase_id: item.purchase_id,
      purchase_item_id: item.id,
      supplier_id: item.supplier_id,
      batch_no: batchNo,
      qty_received_base: Number(item.qty_base),
      qty_remaining_base: 0,
      unit_cost: unitCost,
      purchased_at: item.purchased_at
    });
    const list = createdByProduct.get(item.product_id) ?? [];
    list.push({
      id: batchId,
      purchasedAt: String(item.purchased_at),
      qty: Number(item.qty_base)
    });
    createdByProduct.set(item.product_id, list);
  }

  const warnings: string[] = [];

  await db.transaction(async (trx) => {
    for (let index = 0; index < batchRows.length; index += 200) {
      await trx('purchase_batches').insert(batchRows.slice(index, index + 200));
    }

    const productIds = [...createdByProduct.keys()];
    const stockRows = (await trx('stock_movements')
      .whereIn('product_id', productIds)
      .groupBy('product_id')
      .select('product_id')
      .sum({ total: 'qty_base' })) as Array<{ product_id: string; total: string | number }>;
    const stockByProduct = new Map(stockRows.map((row) => [row.product_id, Number(row.total ?? 0)]));

    const existingRows = (await trx('purchase_batches')
      .whereIn('product_id', productIds)
      .groupBy('product_id')
      .select('product_id')
      .sum({ remaining: 'qty_remaining_base' })) as Array<{
      product_id: string;
      remaining: string | number;
    }>;
    const existingByProduct = new Map(
      existingRows.map((row) => [row.product_id, Number(row.remaining ?? 0)])
    );

    const updates: Array<{ id: string; remaining: number }> = [];
    for (const [productId, batches] of createdByProduct) {
      const stock = stockByProduct.get(productId) ?? 0;
      const existingRemaining = existingByProduct.get(productId) ?? 0;
      let gap = Math.max(0, stock - existingRemaining);
      const ordered = [...batches].sort((a, b) => a.purchasedAt.localeCompare(b.purchasedAt));
      for (const batch of ordered) {
        if (gap <= 0) break;
        const remaining = Math.min(batch.qty, gap);
        updates.push({ id: batch.id, remaining });
        gap -= remaining;
      }
      if (gap > 0) {
        warnings.push(`${productId}: ${gap} stock units could not be matched to purchased batches`);
      }
    }

    for (let index = 0; index < updates.length; index += 200) {
      const chunk = updates.slice(index, index + 200);
      const placeholders = chunk.map(() => '(?::uuid, ?::bigint)').join(', ');
      const params = chunk.flatMap((row) => [row.id, row.remaining]);
      await trx.raw(
        `UPDATE purchase_batches AS b
         SET qty_remaining_base = v.remaining, updated_at = now()
         FROM (VALUES ${placeholders}) AS v(id, remaining)
         WHERE b.id = v.id`,
        params
      );
    }

    await trx('audit_log').insert({
      id: uuid(),
      user_id: null,
      action: 'purchase.batches_backfilled',
      entity: 'purchase_batches',
      entity_id: null,
      details: JSON.stringify({
        createdBatches: batchRows.length,
        products: createdByProduct.size,
        warnings
      })
    });
  });

  console.log(`Backfilled ${batchRows.length} purchase batch(es) for ${createdByProduct.size} product(s).`);
  if (warnings.length > 0) {
    console.warn('Warnings:');
    for (const warning of warnings) console.warn(` - ${warning}`);
  }

  await db.destroy();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
