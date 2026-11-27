import type { Db } from '../db';
import { db } from '../db';
import { camelize } from '../lib/case';

export type PriceType = 'selling' | 'purchase' | 'selling_unit';

export interface PriceHistoryInput {
  productId: string;
  productName: string;
  priceType: PriceType;
  productUnitId?: string | null;
  unitSymbol?: string | null;
  oldPrice: number | null;
  newPrice: number | null;
  reason?: string | null;
  userId: string;
}

export async function recordPriceHistory(trx: Db, input: PriceHistoryInput): Promise<void> {
  await trx('product_price_history').insert({
    product_id: input.productId,
    product_name: input.productName,
    price_type: input.priceType,
    product_unit_id: input.productUnitId ?? null,
    unit_symbol: input.unitSymbol ?? null,
    old_price: input.oldPrice,
    new_price: input.newPrice,
    reason: input.reason ?? null,
    user_id: input.userId
  });
}

export async function listProductPriceHistory(productId: string) {
  const rows = (await db('product_price_history as h')
    .leftJoin('users as u', 'u.id', 'h.user_id')
    .where('h.product_id', productId)
    .select('h.*', 'u.name as user_name')
    .orderBy('h.created_at', 'desc')
    .limit(50)) as Record<string, unknown>[];

  return rows.map((row) => camelize(row));
}
