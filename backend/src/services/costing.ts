import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import { roundUnitCost } from '../lib/money';

export async function recomputeProductCostFromBatches(
  trx: Db,
  productId: string,
  userId: string,
  source: string,
  referenceId?: string
): Promise<number | null> {
  const product = (await trx('products').where({ id: productId }).first()) as
    | { cost_per_base: number }
    | undefined;
  if (!product) return null;

  const totals = (await trx('purchase_batches')
    .where({ product_id: productId })
    .where('qty_remaining_base', '>', 0)
    .select(
      trx.raw('COALESCE(SUM(qty_remaining_base * unit_cost), 0) as value'),
      trx.raw('COALESCE(SUM(qty_remaining_base), 0) as qty')
    )
    .first()) as { value: string | number; qty: string | number } | undefined;

  const remainingQty = Number(totals?.qty ?? 0);
  const remainingValue = Number(totals?.value ?? 0);
  if (remainingQty <= 0) return null;

  const newCost = roundUnitCost(remainingValue / remainingQty);
  const currentCost = Number(product.cost_per_base);
  if (newCost === currentCost) return newCost;

  await trx('products')
    .where({ id: productId })
    .update({ cost_per_base: newCost, updated_at: trx.fn.now() });

  await writeAudit(trx, {
    userId,
    action: 'product.cost_change',
    entity: 'products',
    entityId: productId,
    details: { source, referenceId: referenceId ?? null, from: currentCost, to: newCost }
  });

  return newCost;
}
