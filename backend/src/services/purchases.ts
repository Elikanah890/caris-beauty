import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/errors';
import { writeAudit } from '../lib/audit';
import { lineTotal, roundMoney } from '../lib/money';
import { uuid } from '../lib/ids';
import { getProduct, getStock } from './stock';
import { camelize } from '../lib/case';
import type { AuthUser } from '../lib/types';

export interface PurchaseItemInput {
  id?: string;
  productId: string;
  unitId: string;
  qty: number;
  qtyBase?: number;
  costPerBase?: number;
  costPerUnit?: number;
  movementId?: string;
}

export interface CreatePurchaseInput {
  id?: string;
  supplierId?: string | null;
  reference?: string | null;
  notes?: string | null;
  purchasedAt?: string;
  deviceId?: string | null;
  transportCost?: number;
  loadingCost?: number;
  otherCost?: number;
  paidVia?: string | null;
  amountPaid?: number;
  items: PurchaseItemInput[];
}

function mapPurchase(row: Record<string, unknown>): Record<string, unknown> {
  const mapped = camelize<Record<string, unknown>>(row);
  mapped.landedCost = Number(row.total_cost ?? 0) + Number(row.extra_cost_total ?? 0);
  return mapped;
}

export async function getPurchaseDetail(trx: Db, purchaseId: string) {
  const purchase = (await trx('purchases as p')
    .leftJoin('suppliers as s', 's.id', 'p.supplier_id')
    .leftJoin('users as u', 'u.id', 'p.created_by')
    .where('p.id', purchaseId)
    .select('p.*', 's.name as supplier_name', 'u.name as created_by_name')
    .first()) as Record<string, unknown> | undefined;
  if (!purchase) throw notFound('Purchase not found');
  const items = (await trx('purchase_items').where({ purchase_id: purchaseId })) as Record<
    string,
    unknown
  >[];
  return {
    ...mapPurchase(purchase),
    items: items.map((i) => {
      const mapped = camelize(i) as Record<string, unknown>;
      mapped.qty = Number(mapped.qty);
      return mapped;
    })
  };
}

export async function createPurchase(
  trx: Db,
  user: AuthUser,
  input: CreatePurchaseInput
) {
  const purchaseId = input.id ?? uuid();
  if (input.id) {
    const existing = await trx('purchases').where({ id: input.id }).first();
    if (existing) return getPurchaseDetail(trx, input.id);
  }
  if (!input.items?.length) throw badRequest('A purchase needs at least one item', 'items');

  if (input.supplierId) {
    const supplier = await trx('suppliers').where({ id: input.supplierId }).first();
    if (!supplier) throw badRequest('Supplier not found', 'supplierId');
  }

  const paidVia = input.paidVia && ['cash', 'mpesa', 'tigopesa', 'airtel', 'bank'].includes(input.paidVia)
    ? input.paidVia
    : null;
  const transportCost = Math.max(0, roundMoney(Number(input.transportCost ?? 0)));
  const loadingCost = Math.max(0, roundMoney(Number(input.loadingCost ?? 0)));
  const otherCost = Math.max(0, roundMoney(Number(input.otherCost ?? 0)));
  const extraCostTotal = transportCost + loadingCost + otherCost;
  const requestedPaid = Math.max(0, roundMoney(Number(input.amountPaid ?? 0)));

  const prepared: Array<Record<string, unknown>> = [];
  let goodsTotal = 0;

  const units = (await trx('units').select('id', 'name', 'symbol', 'is_base')) as Array<{
    id: string;
    name: string;
    symbol: string;
    is_base: boolean;
  }>;
  const unitById = new Map(units.map((unit) => [unit.id, unit]));
  const productCache = new Map<string, Awaited<ReturnType<typeof getProduct>>>();
  const conversionsByProduct = new Map<string, Array<{ unit_id: string; factor: number; price_override: number | null }>>();

  const resolveCached = async (
    productId: string,
    unitId: string,
    qty: number,
    clientQtyBase?: number | null
  ) => {
    let product = productCache.get(productId);
    if (!product) {
      product = await getProduct(trx, productId);
      productCache.set(productId, product);
    }
    const unit = unitById.get(unitId);
    if (!unit) throw badRequest('Unit not found', 'unitId');

    let factor = 1;
    let priceOverride: number | null = null;
    if (unitId !== product.base_unit_id) {
      let conversions = conversionsByProduct.get(productId);
      if (!conversions) {
        conversions = (await trx('product_units')
          .where({ product_id: productId })
          .select('unit_id', 'factor', 'price_override')) as Array<{
          unit_id: string;
          factor: number;
          price_override: number | null;
        }>;
        conversionsByProduct.set(productId, conversions);
      }
      const conversion = conversions.find((entry) => entry.unit_id === unitId);
      if (!conversion) throw badRequest(`This product cannot be sold in ${unit.name}`, 'unitId');
      factor = Number(conversion.factor);
      priceOverride = conversion.price_override === null ? null : Number(conversion.price_override);
    }

    const qtyBase = Math.sign(qty) * Math.round(Math.abs(qty) * factor);
    if (qtyBase === 0) throw badRequest('Quantity must be greater than zero', 'qty');
    if (
      typeof clientQtyBase === 'number' &&
      Number.isFinite(clientQtyBase) &&
      Math.abs(clientQtyBase - qtyBase) > 1
    ) {
      throw badRequest('Quantity conversion mismatch. Please refresh and try again.', 'qtyBase');
    }

    return {
      product,
      unit: { id: unit.id, name: unit.name, symbol: unit.symbol, is_base: unit.is_base },
      factor,
      qtyBase,
      pricePerUnit: priceOverride !== null ? priceOverride : Math.round(product.price_per_base * factor),
      pricePerBase: product.price_per_base
    };
  };

  for (const item of input.items) {
    const resolved = await resolveCached(
      item.productId,
      item.unitId,
      Number(item.qty),
      item.qtyBase
    );
    const product = resolved.product;

    let costPerBase: number;
    if (item.costPerBase !== undefined) {
      costPerBase = Math.max(0, roundMoney(Number(item.costPerBase)));
    } else if (item.costPerUnit !== undefined) {
      costPerBase = Math.max(0, roundMoney(Number(item.costPerUnit) / resolved.factor));
    } else {
      costPerBase = product.cost_per_base;
    }

    // The line total must use the actual per-unit purchase cost, never the
    // rounded per-base cost multiplied back up. This keeps offline and online
    // totals identical to the shilling.
    const unitCost = item.costPerUnit !== undefined
      ? roundMoney(Number(item.costPerUnit))
      : costPerBase * resolved.factor;
    const line = lineTotal(Number(item.qty), unitCost);
    goodsTotal += line;

    prepared.push({
      id: item.id ?? uuid(),
      product_id: product.id,
      product_name: product.name,
      unit_id: resolved.unit.id,
      unit_symbol: resolved.unit.symbol,
      qty: Number(item.qty),
      qty_base: resolved.qtyBase,
      factor: resolved.factor,
      cost_per_base: costPerBase,
      line_total: line,
      movement_id: item.movementId ?? uuid()
    });
  }

  // Allocate transport, loading and other costs across lines in proportion to
  // their goods value. The final line receives the rounding remainder so the
  // allocated total always equals the extra cost total exactly.
  if (prepared.length > 0) {
    const baseForAllocation = prepared.reduce((sum, item) => sum + Number(item.line_total), 0);
    let allocatedSoFar = 0;
    prepared.forEach((item, index) => {
      const isLast = index === prepared.length - 1;
      const lineValue = Number(item.line_total);
      const rawAllocation =
        baseForAllocation > 0
          ? Math.floor((extraCostTotal * lineValue) / baseForAllocation)
          : Math.floor(extraCostTotal / prepared.length);
      const allocated = isLast ? extraCostTotal - allocatedSoFar : rawAllocation;
      const safeAllocated = Math.max(0, allocated);
      allocatedSoFar += safeAllocated;
      const actualLineTotal = lineValue + safeAllocated;
      const qtyBase = Number(item.qty_base);
      const actualCostPerBase =
        qtyBase > 0 ? Math.round(actualLineTotal / qtyBase) : Number(item.cost_per_base);
      item.allocated_extra_cost = safeAllocated;
      item.actual_cost_per_base = actualCostPerBase;
      item.actual_line_total = actualLineTotal;
    });
  }

  const purchaseTotals = new Map<string, { qtyBase: number; costValue: number }>();
  for (const item of prepared) {
    const productId = item.product_id as string;
    const aggregate = purchaseTotals.get(productId) ?? { qtyBase: 0, costValue: 0 };
    aggregate.qtyBase += Number(item.qty_base);
    aggregate.costValue += Number(item.actual_line_total);
    purchaseTotals.set(productId, aggregate);
  }

  const purchasedAt = input.purchasedAt ? new Date(input.purchasedAt) : new Date();
  if (Number.isNaN(purchasedAt.getTime())) throw badRequest('Invalid purchase date', 'purchasedAt');

  await trx('purchases').insert({
    id: purchaseId,
    supplier_id: input.supplierId ?? null,
    device_id: input.deviceId ?? null,
    reference: input.reference ?? null,
    total_cost: goodsTotal,
    transport_cost: transportCost,
    loading_cost: loadingCost,
    other_cost: otherCost,
    extra_cost_total: extraCostTotal,
    paid_via: paidVia,
    amount_paid: paidVia ? Math.min(requestedPaid, goodsTotal + extraCostTotal) : 0,
    status: 'received',
    notes: input.notes ?? null,
    created_by: user.id,
    purchased_at: purchasedAt
  });

  const itemRows = prepared.map((item, index) => {
    const copy = { ...item };
    delete copy.movement_id;
    return {
      ...copy,
      id: item.id as string,
      purchase_id: purchaseId,
      allocated_extra_cost: item.allocated_extra_cost,
      actual_cost_per_base: item.actual_cost_per_base,
      actual_line_total: item.actual_line_total,
      created_at: new Date(purchasedAt.getTime() + index).toISOString()
    };
  });
  await trx('purchase_items').insert(itemRows);

  await trx('purchase_batches').insert(
    prepared.map((item, index) => ({
      id: uuid(),
      product_id: item.product_id,
      purchase_id: purchaseId,
      purchase_item_id: item.id,
      supplier_id: input.supplierId ?? null,
      batch_no:
        input.reference?.trim()
          ? `${input.reference.trim()}-${index + 1}`
          : `B-${purchaseId.slice(0, 8)}-${index + 1}`,
      qty_received_base: item.qty_base,
      qty_remaining_base: item.qty_base,
      unit_cost: item.actual_cost_per_base,
      purchased_at: purchasedAt
    }))
  );

  await trx('stock_movements').insert(
    prepared.map((item) => ({
      id: item.movement_id,
      product_id: item.product_id,
      movement_type: 'purchase',
      qty_base: item.qty_base,
      unit_cost: item.actual_cost_per_base,
      reference_type: 'purchase',
      reference_id: purchaseId,
      user_id: user.id,
      device_id: input.deviceId ?? null
    }))
  );

  // Weighted-average cost uses the actual landed value (goods + allocated
  // transport/loading/other costs) so COGS and profit reflect the real cost.
  for (const [productId, aggregate] of purchaseTotals) {
    if (aggregate.qtyBase <= 0) continue;
    const product = await trx('products').where({ id: productId }).first();
    if (!product) continue;

    const stockAfter = await getStock(trx, productId);
    const previousStock = stockAfter - aggregate.qtyBase;
    const currentCost = Number(product.cost_per_base);
    const incomingCost = aggregate.costValue / aggregate.qtyBase;
    const denominator = previousStock + aggregate.qtyBase;
    const newCost =
      previousStock > 0 && denominator > 0
        ? Math.round(
            (previousStock * currentCost + aggregate.costValue) / denominator
          )
        : Math.round(incomingCost);

    if (newCost !== currentCost) {
      await trx('products')
        .where({ id: productId })
        .update({ cost_per_base: newCost, updated_at: trx.fn.now() });
      await writeAudit(trx, {
        userId: user.id,
        action: 'product.cost_change',
        entity: 'products',
        entityId: productId,
        details: {
          source: 'purchase',
          purchaseId,
          from: currentCost,
          to: newCost,
          previousStock,
          incomingQty: aggregate.qtyBase
        }
      });
    }
  }

  await writeAudit(trx, {
    userId: user.id,
    action: 'purchase.created',
    entity: 'purchases',
    entityId: purchaseId,
    details: {
      goodsTotal,
      extraCostTotal,
      transportCost,
      loadingCost,
      otherCost,
      landedTotal: goodsTotal + extraCostTotal,
      items: prepared.length,
      supplierId: input.supplierId ?? null
    }
  });

  return getPurchaseDetail(trx, purchaseId);
}


export async function voidPurchase(trx: Db, user: AuthUser, purchaseId: string) {
  const purchase = (await trx('purchases').where({ id: purchaseId }).forUpdate().first()) as
    | { id: string; status: string; reference: string | null; total_cost: number; extra_cost_total: number }
    | undefined;
  if (!purchase) throw notFound('Purchase not found');
  if (purchase.status === 'voided') {
    throw conflict('ALREADY_VOIDED', 'This purchase is already voided');
  }

  const items = (await trx('purchase_items').where({ purchase_id: purchaseId })) as Array<{
    id: string;
    product_id: string | null;
    product_name: string;
    qty_base: number;
    cost_per_base: number;
    actual_cost_per_base: number | null;
  }>;

  const batches = (await trx('purchase_batches').where({ purchase_id: purchaseId })) as Array<{
    id: string;
  }>;

  if (batches.length > 0) {
    const consumed = await trx('sale_batch_allocations')
      .whereIn('batch_id', batches.map((batch) => batch.id))
      .first();
    if (consumed) {
      throw conflict(
        'BATCHES_CONSUMED',
        'Some stock from this purchase was already sold. Use a stock adjustment or supplier return instead.'
      );
    }
  }

  const qtyByProduct = new Map<string, number>();
  for (const item of items) {
    if (!item.product_id) continue;
    qtyByProduct.set(
      item.product_id,
      (qtyByProduct.get(item.product_id) ?? 0) + Number(item.qty_base)
    );
  }

  for (const [productId, qty] of qtyByProduct) {
    const stock = await getStock(trx, productId);
    if (stock < qty) {
      throw conflict(
        'INSUFFICIENT_STOCK',
        'Cannot void this purchase because part of its stock is no longer on hand.'
      );
    }
  }

  await trx('purchases')
    .where({ id: purchaseId })
    .update({ status: 'voided', updated_at: trx.fn.now() });

  if (batches.length > 0) {
    await trx('purchase_batches')
      .where({ purchase_id: purchaseId })
      .update({ qty_remaining_base: 0, updated_at: trx.fn.now() });
  }

  if (items.length > 0) {
    await trx('stock_movements').insert(
      items
        .filter((item) => item.product_id)
        .map((item) => ({
          id: uuid(),
          product_id: item.product_id,
          movement_type: 'purchase_void',
          qty_base: -Number(item.qty_base),
          unit_cost: Number(item.actual_cost_per_base ?? item.cost_per_base ?? 0),
          reference_type: 'purchase',
          reference_id: purchaseId,
          note: 'Purchase voided',
          user_id: user.id
        }))
    );
  }

  for (const [productId] of qtyByProduct) {
    const product = (await trx('products').where({ id: productId }).first()) as
      | { cost_per_base: number }
      | undefined;
    if (!product) continue;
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
    if (remainingQty <= 0) continue;
    const newCost = Math.round(remainingValue / remainingQty);
    const currentCost = Number(product.cost_per_base);
    if (newCost !== currentCost) {
      await trx('products')
        .where({ id: productId })
        .update({ cost_per_base: newCost, updated_at: trx.fn.now() });
      await writeAudit(trx, {
        userId: user.id,
        action: 'product.cost_change',
        entity: 'products',
        entityId: productId,
        details: { source: 'purchase_void', purchaseId, from: currentCost, to: newCost }
      });
    }
  }

  await writeAudit(trx, {
    userId: user.id,
    action: 'purchase.voided',
    entity: 'purchases',
    entityId: purchaseId,
    details: {
      reference: purchase.reference,
      goodsTotal: Number(purchase.total_cost ?? 0),
      extraCostTotal: Number(purchase.extra_cost_total ?? 0),
      items: items.length
    }
  });

  return getPurchaseDetail(trx, purchaseId);
}
