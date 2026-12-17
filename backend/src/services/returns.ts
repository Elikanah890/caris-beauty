import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/errors';
import { writeAudit } from '../lib/audit';
import { uuid } from '../lib/ids';
import { lineCost } from '../lib/money';
import { camelize } from '../lib/case';
import { getStock } from './stock';
import { recomputeProductCostFromBatches } from './costing';
import type { AuthUser } from '../lib/types';

const REFUND_VIAS = ['cash', 'mpesa', 'tigopesa', 'airtel', 'bank'] as const;

export interface CreateSaleReturnInput {
  saleItemId: string;
  qtyBase: number;
  refundAmount?: number;
  restocked?: boolean;
  refundVia?: (typeof REFUND_VIAS)[number];
  reason?: string | null;
}

export async function createSaleReturn(trx: Db, user: AuthUser, saleId: string, input: CreateSaleReturnInput) {
  const sale = (await trx('sales').where({ id: saleId }).forUpdate().first()) as
    | { id: string; status: string; subtotal: number; total: number; receipt_no: string }
    | undefined;
  if (!sale) throw notFound('Sale not found');
  if (sale.status !== 'completed') {
    throw conflict('SALE_NOT_ACTIVE', 'Only completed sales can be returned');
  }

  const item = (await trx('sale_items')
    .where({ id: input.saleItemId, sale_id: saleId })
    .forUpdate()
    .first()) as
    | {
        id: string;
        product_id: string | null;
        product_name: string;
        qty_base: number;
        line_total: number;
        cost_per_base: number;
      }
    | undefined;
  if (!item) throw badRequest('Sale item not found on this sale', 'saleItemId');

  const qtyBase = Math.round(Number(input.qtyBase));
  if (!Number.isInteger(qtyBase) || qtyBase <= 0) {
    throw badRequest('Return quantity must be greater than zero', 'qtyBase');
  }

  const priorRows = (await trx('sale_returns')
    .where({ sale_item_id: item.id })
    .select('qty_base', 'refund_amount')) as Array<{ qty_base: number; refund_amount: number }>;
  const priorQty = priorRows.reduce((sum, row) => sum + Number(row.qty_base), 0);
  if (priorQty + qtyBase > Number(item.qty_base)) {
    throw conflict(
      'RETURN_EXCEEDS_SOLD',
      `Only ${Number(item.qty_base) - priorQty} unit(s) remain returnable for this item.`
    );
  }

  const discountRatio = Number(sale.subtotal) > 0 ? Number(sale.total) / Number(sale.subtotal) : 1;
  const maxRefundForItem = Math.round(Number(item.line_total) * discountRatio);
  const alreadyRefunded = priorRows.reduce((sum, row) => sum + Number(row.refund_amount), 0);
  const maxRefundNow = Math.max(0, maxRefundForItem - alreadyRefunded);
  const proportionalRefund = Math.round(
    (Number(item.line_total) * discountRatio * qtyBase) / Number(item.qty_base)
  );
  const refundAmount =
    input.refundAmount === undefined ? Math.min(proportionalRefund, maxRefundNow) : Math.round(Number(input.refundAmount));
  if (!Number.isFinite(refundAmount) || refundAmount < 0) {
    throw badRequest('Refund amount is invalid', 'refundAmount');
  }
  if (refundAmount > maxRefundNow) {
    throw badRequest(`Refund cannot exceed ${maxRefundNow} for this return`, 'refundAmount');
  }

  const refundVia = input.refundVia && REFUND_VIAS.includes(input.refundVia) ? input.refundVia : 'cash';
  const restocked = input.restocked !== false;

  const rows = (await trx('sale_returns')
    .insert({
      id: uuid(),
      sale_id: saleId,
      sale_item_id: item.id,
      product_id: item.product_id,
      product_name: item.product_name,
      qty_base: qtyBase,
      refund_amount: refundAmount,
      cost_per_base: Number(item.cost_per_base),
      restocked,
      refund_via: refundVia,
      reason: input.reason ?? null,
      user_id: user.id
    })
    .returning('*')) as Record<string, unknown>[];

  if (restocked && item.product_id) {
    let toRestore = qtyBase;
    if (item.id) {
      const allocations = (await trx('sale_batch_allocations')
        .where({ sale_item_id: item.id })
        .orderBy('created_at', 'desc')
        .forUpdate()
        .select('id', 'batch_id', 'qty_base')) as Array<{
        id: string;
        batch_id: string;
        qty_base: number;
      }>;
      for (const allocation of allocations) {
        if (toRestore <= 0) break;
        const take = Math.min(Number(allocation.qty_base), toRestore);
        if (take <= 0) continue;
        await trx('purchase_batches')
          .where({ id: allocation.batch_id })
          .increment('qty_remaining_base', take)
          .update({ updated_at: trx.fn.now() });
        const left = Number(allocation.qty_base) - take;
        if (left > 0) {
          await trx('sale_batch_allocations')
            .where({ id: allocation.id })
            .update({ qty_base: left });
        } else {
          await trx('sale_batch_allocations').where({ id: allocation.id }).delete();
        }
        toRestore -= take;
      }
    }
    await trx('stock_movements').insert({
      id: uuid(),
      product_id: item.product_id,
      movement_type: 'sale_return',
      qty_base: qtyBase,
      unit_cost: Number(item.cost_per_base),
      reference_type: 'sale',
      reference_id: saleId,
      note: input.reason ?? 'Sale return',
      user_id: user.id
    });
  }

  await writeAudit(trx, {
    userId: user.id,
    action: 'sale.returned',
    entity: 'sales',
    entityId: saleId,
    details: {
      receiptNo: sale.receipt_no,
      saleItemId: item.id,
      productName: item.product_name,
      qtyBase,
      refundAmount,
      restocked,
      refundVia
    }
  });

  return camelize(rows[0]);
}

export async function createPurchaseReturn(trx: Db, user: AuthUser, purchaseId: string, input: {
  purchaseItemId: string;
  qtyBase: number;
  reason?: string | null;
}) {
  const purchase = (await trx('purchases').where({ id: purchaseId }).forUpdate().first()) as
    | { id: string; status: string; reference: string | null }
    | undefined;
  if (!purchase) throw notFound('Purchase not found');
  if (purchase.status !== 'received') {
    throw conflict('PURCHASE_NOT_ACTIVE', 'Only received purchases can be returned');
  }

  const item = (await trx('purchase_items')
    .where({ id: input.purchaseItemId, purchase_id: purchaseId })
    .first()) as
    | {
        id: string;
        product_id: string | null;
        product_name: string;
        qty_base: number;
        cost_per_base: number;
        actual_cost_per_base: number | null;
      }
    | undefined;
  if (!item) throw badRequest('Purchase item not found on this purchase', 'purchaseItemId');

  const qtyBase = Math.round(Number(input.qtyBase));
  if (!Number.isInteger(qtyBase) || qtyBase <= 0) {
    throw badRequest('Return quantity must be greater than zero', 'qtyBase');
  }

  const batch = (await trx('purchase_batches')
    .where({ purchase_item_id: item.id })
    .orderBy('created_at', 'asc')
    .forUpdate()
    .first()) as
    | { id: string; qty_remaining_base: number; unit_cost: number }
    | undefined;

  if (batch) {
    if (qtyBase > Number(batch.qty_remaining_base)) {
      throw conflict(
        'RETURN_EXCEEDS_BATCH',
        `Only ${Number(batch.qty_remaining_base)} unit(s) remain in this batch.`
      );
    }
  } else if (item.product_id) {
    const stock = await getStock(trx, item.product_id);
    if (stock < qtyBase) throw conflict('INSUFFICIENT_STOCK', 'Not enough stock on hand to return');
  }

  const unitCost = Number(batch?.unit_cost ?? item.actual_cost_per_base ?? item.cost_per_base);
  const creditAmount = lineCost(qtyBase, unitCost);

  const rows = (await trx('purchase_returns')
    .insert({
      id: uuid(),
      purchase_id: purchaseId,
      purchase_item_id: item.id,
      batch_id: batch?.id ?? null,
      product_id: item.product_id,
      product_name: item.product_name,
      qty_base: qtyBase,
      credit_amount: creditAmount,
      unit_cost: unitCost,
      reason: input.reason ?? null,
      user_id: user.id
    })
    .returning('*')) as Record<string, unknown>[];

  if (batch) {
    await trx('purchase_batches')
      .where({ id: batch.id })
      .update({
        qty_remaining_base: Number(batch.qty_remaining_base) - qtyBase,
        updated_at: trx.fn.now()
      });
  }

  if (item.product_id) {
    await trx('stock_movements').insert({
      id: uuid(),
      product_id: item.product_id,
      movement_type: 'purchase_return',
      qty_base: -qtyBase,
      unit_cost: unitCost,
      reference_type: 'purchase',
      reference_id: purchaseId,
      note: input.reason ?? 'Purchase return',
      user_id: user.id
    });
    await recomputeProductCostFromBatches(trx, item.product_id, user.id, 'purchase_return', purchaseId);
  }

  await writeAudit(trx, {
    userId: user.id,
    action: 'purchase.returned',
    entity: 'purchases',
    entityId: purchaseId,
    details: {
      reference: purchase.reference,
      purchaseItemId: item.id,
      productName: item.product_name,
      qtyBase,
      unitCost,
      creditAmount
    }
  });

  return camelize(rows[0]);
}
