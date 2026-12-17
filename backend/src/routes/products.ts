import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db';
import { asyncHandler, badRequest, conflict, notFound } from '../lib/errors';
import { camelize } from '../lib/case';
import { writeAudit } from '../lib/audit';
import { roundUnitCost } from '../lib/money';
import { authRequired, requireOwner, requirePermission, requireAnyPermission } from '../middleware/auth';
import { validateBody, validateQuery } from '../middleware/validate';
import { getProduct, getStock } from '../services/stock';
import { createPurchase } from '../services/purchases';
import { listProductPriceHistory, recordPriceHistory } from '../services/pricing';
import { listProductBatches } from '../services/batches';
import type { Request, Response } from 'express';

export const productsRouter = Router();

const unitConversionSchema = z.object({
  id: z.string().uuid().optional(),
  unitId: z.string().uuid(),
  factor: z.coerce.number().int().positive(),
  priceOverride: z.coerce.number().int().min(0).nullable().optional()
});

const productSchema = z.object({
  name: z.string().min(1).max(160),
  sku: z.string().max(80).nullable().optional(),
  barcode: z.string().max(80).nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  segment: z.string().max(80).nullable().optional(),
  variant: z.string().max(120).nullable().optional(),
  baseUnitId: z.string().uuid(),
  costPerBase: z.coerce.number().min(0),
  pricePerBase: z.coerce.number().int().min(0),
  reorderLevelBase: z.coerce.number().int().min(0).optional(),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  isActive: z.boolean().optional(),
  units: z.array(unitConversionSchema).optional()
});

const updateSchema = productSchema.partial().extend({
  reason: z.string().max(300).optional()
});

const priceUpdateSchema = z
  .object({
    pricePerBase: z.coerce.number().int().min(0).optional(),
    costPerBase: z.coerce.number().min(0).optional(),
    unitPrices: z
      .array(
        z.object({
          unitId: z.string().uuid(),
          priceOverride: z.coerce.number().int().min(0).nullable()
        })
      )
      .optional(),
    reason: z.string().max(300).nullable().optional()
  })
  .refine(
    (value) =>
      value.pricePerBase !== undefined ||
      value.costPerBase !== undefined ||
      (value.unitPrices?.length ?? 0) > 0,
    'Enter at least one price to update'
  );

const withStockSchema = z.object({
  product: productSchema.omit({ costPerBase: true }),
  initialStock: z.object({
    supplierId: z.string().uuid().nullable().optional(),
    supplierName: z.string().max(160).nullable().optional(),
    quantity: z.coerce.number().positive('Quantity must be greater than zero'),
    // Quantity and cost may be given per packaging unit (2 bags at 120,000 each)
    // or, as before, per base unit.
    unitId: z.string().uuid().optional(),
    costPerUnit: z.coerce.number().int().min(0).optional(),
    costPerBase: z.coerce.number().min(0).optional(),
    reference: z.string().max(80).nullable().optional(),
    paidVia: z.enum(['cash', 'mpesa', 'tigopesa', 'airtel', 'bank']).nullable().optional(),
    amountPaid: z.coerce.number().int().min(0).optional(),
    purchaseDate: z.string().optional()
  })
}).refine(
  (value) =>
    value.initialStock.costPerUnit !== undefined || value.initialStock.costPerBase !== undefined,
  { message: 'Enter the buying cost', path: ['initialStock', 'costPerUnit'] }
);

const listQuery = z.object({
  q: z.string().max(100).optional(),
  category: z.string().uuid().optional(),
  active: z.enum(['true', 'false']).optional()
});

const movementsQuery = z.object({
  from: z.string().optional(),
  to: z.string().optional()
});

async function hydrate(products: Record<string, unknown>[]) {
  if (products.length === 0) return [];
  const ids = products.map((p) => p.id as string);
  const conversions = (await db('product_units as pu')
    .join('units as u', 'u.id', 'pu.unit_id')
    .whereIn('pu.product_id', ids)
    .select(
      'pu.*',
      'u.name as unit_name',
      'u.symbol as unit_symbol'
    )) as Record<string, unknown>[];

  const byProduct = new Map<string, Record<string, unknown>[]>();
  for (const c of conversions) {
    const key = c.product_id as string;
    const list = byProduct.get(key) ?? [];
    list.push(camelize(c) as Record<string, unknown>);
    byProduct.set(key, list);
  }

  return products.map((p) => {
    const product = camelize(p) as Record<string, unknown>;
    const base = {
      unitId: p.base_unit_id,
      unitName: p.base_unit_name,
      unitSymbol: p.base_unit_symbol,
      factor: 1,
      priceOverride: null,
      isBase: true
    };
    const list = (byProduct.get(p.id as string) ?? []).map((u) => ({ ...u, isBase: false }));
    product.units = [base, ...list];
    return product;
  });
}

async function loadProductResponse(id: string) {
  const row = (await db('products as p')
    .leftJoin('categories as c', 'c.id', 'p.category_id')
    .leftJoin('units as u', 'u.id', 'p.base_unit_id')
    .where('p.id', id)
    .select('p.*', 'c.name as category_name', 'u.name as base_unit_name', 'u.symbol as base_unit_symbol')
    .first()) as Record<string, unknown>;
  const stockBase = await getStock(db, id);
  const [hydrated] = await hydrate([row]);
  return { ...hydrated, stockBase };
}

function applyProductRow(row: Record<string, unknown>) {
  return camelize(row) as Record<string, unknown>;
}

productsRouter.get(
  '/',
  authRequired,
  validateQuery(listQuery),
  asyncHandler(async (req: Request, res: Response) => {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const stockSub = db('stock_movements')
      .select('product_id')
      .sum({ stock_base: 'qty_base' })
      .groupBy('product_id')
      .as('sm');

    const query = db('products as p')
      .leftJoin('categories as c', 'c.id', 'p.category_id')
      .leftJoin('units as u', 'u.id', 'p.base_unit_id')
      .leftJoin(stockSub, 'sm.product_id', 'p.id')
      .whereNull('p.deleted_at')
      .select(
        'p.*',
        'c.name as category_name',
        'u.name as base_unit_name',
        'u.symbol as base_unit_symbol',
        db.raw('COALESCE(sm.stock_base, 0)::bigint as stock_base')
      )
      .orderBy('p.name', 'asc');

    if (q.q) {
      query.where((builder) => {
        builder
          .whereILike('p.name', `%${q.q}%`)
          .orWhereILike('p.barcode', `%${q.q}%`)
          .orWhereILike('p.sku', `%${q.q}%`);
      });
    }
    if (q.category) query.where('p.category_id', q.category);
    if (q.active) query.where('p.is_active', q.active === 'true');

    const rows = (await query) as Record<string, unknown>[];
    res.json({ products: await hydrate(rows) });
  })
);

productsRouter.get(
  '/:id',
  authRequired,
  asyncHandler(async (req: Request, res: Response) => {
    const row = (await db('products as p')
      .leftJoin('categories as c', 'c.id', 'p.category_id')
      .leftJoin('units as u', 'u.id', 'p.base_unit_id')
      .where('p.id', req.params.id)
      .whereNull('p.deleted_at')
      .select('p.*', 'c.name as category_name', 'u.name as base_unit_name', 'u.symbol as base_unit_symbol')
      .first()) as Record<string, unknown> | undefined;
    if (!row) throw notFound('Product not found');
    const stockBase = await getStock(db, row.id as string);
    const [hydrated] = await hydrate([row]);
    res.json({ product: { ...hydrated, stockBase } });
  })
);

productsRouter.get(
  '/:id/stock',
  authRequired,
  requireAnyPermission('stock.view', 'sales.make'),
  asyncHandler(async (req: Request, res: Response) => {
    const product = await getProduct(db, req.params.id as string);
    const stockBase = await getStock(db, product.id);
    const unit = await db('units').where({ id: product.base_unit_id }).first();
    const conversions = await db('product_units as pu')
      .join('units as u', 'u.id', 'pu.unit_id')
      .where('pu.product_id', product.id)
      .select('pu.factor', 'u.name', 'u.symbol', 'u.id');

    const byUnit = conversions.map((c) => ({
      unitId: c.id,
      unitName: c.name,
      unitSymbol: c.symbol,
      factor: Number(c.factor),
      qty: Number(c.factor) > 0 ? stockBase / Number(c.factor) : 0
    }));

    res.json({
      productId: product.id,
      stockBase,
      baseUnit: unit,
      byUnit,
      reorderLevelBase: product.reorder_level_base
    });
  })
);

productsRouter.get(
  '/:id/movements',
  authRequired,
  requirePermission('stock.view'),
  validateQuery(movementsQuery),
  asyncHandler(async (req: Request, res: Response) => {
    const q = req.query as unknown as z.infer<typeof movementsQuery>;
    await getProduct(db, req.params.id as string);
    const query = db('stock_movements as sm')
      .leftJoin('users as u', 'u.id', 'sm.user_id')
      .where('sm.product_id', req.params.id)
      .select('sm.*', 'u.name as user_name')
      .orderBy('sm.created_at', 'desc')
      .limit(300);
    if (q.from) query.where('sm.created_at', '>=', new Date(q.from));
    if (q.to) query.where('sm.created_at', '<=', new Date(q.to));
    const rows = (await query) as Record<string, unknown>[];
    res.json({ movements: rows.map((r) => camelize(r)) });
  })
);

productsRouter.post(
  '/',
  authRequired,
  requireOwner,
  validateBody(productSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.auth!.user;
    const body = req.body as z.infer<typeof productSchema>;

    const baseUnit = await db('units').where({ id: body.baseUnitId }).first();
    if (!baseUnit) throw badRequest('Base unit not found', 'baseUnitId');
    if (!baseUnit.is_base) throw badRequest('Base unit must be piece, gram or millilitre', 'baseUnitId');
    if (body.categoryId) {
      const category = await db('categories').where({ id: body.categoryId }).first();
      if (!category) throw badRequest('Category not found', 'categoryId');
    }
    for (const u of body.units ?? []) {
      if (u.unitId === body.baseUnitId) throw badRequest('Base unit does not need a conversion', 'units');
      const unit = await db('units').where({ id: u.unitId }).first();
      if (!unit) throw badRequest('Unit not found', 'units');
    }

    const product = await db.transaction(async (trx) => {
      const rows = (await trx('products')
        .insert({
          name: body.name,
          sku: body.sku ?? null,
          barcode: body.barcode ?? null,
          category_id: body.categoryId ?? null,
          segment: body.segment ?? null,
          variant: body.variant ?? null,
          base_unit_id: body.baseUnitId,
          cost_per_base: body.costPerBase,
          price_per_base: body.pricePerBase,
          reorder_level_base: body.reorderLevelBase ?? 0,
          expiry_date: body.expiryDate ?? null,
          is_active: body.isActive ?? true
        })
        .returning('*')) as Record<string, unknown>[];

      const created = rows[0]!;
      if (body.units?.length) {
        await trx('product_units').insert(
          body.units.map((u) => ({
            product_id: created.id,
            unit_id: u.unitId,
            factor: u.factor,
            price_override: u.priceOverride ?? null
          }))
        );
      }

      await writeAudit(trx, {
        userId: user.id,
        action: 'product.created',
        entity: 'products',
        entityId: created.id as string,
        details: {
          name: body.name,
          pricePerBase: body.pricePerBase,
          costPerBase: body.costPerBase
        }
      });
      return created;
    });

    const [hydrated] = await hydrate([product]);
    res.status(201).json({ product: hydrated });
  })
);

productsRouter.post(
  '/with-stock',
  authRequired,
  requirePermission('stock.receive'),
  validateBody(withStockSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.auth!.user;
    const body = req.body as z.infer<typeof withStockSchema>;
    const { product: input, initialStock } = body;

    const baseUnit = await db('units').where({ id: input.baseUnitId }).first();
    if (!baseUnit) throw badRequest('Base unit not found', 'product.baseUnitId');
    if (!baseUnit.is_base) {
      throw badRequest('Base unit must be piece, gram or millilitre', 'product.baseUnitId');
    }
    if (input.categoryId) {
      const category = await db('categories').where({ id: input.categoryId }).first();
      if (!category) throw badRequest('Category not found', 'product.categoryId');
    }
    for (const u of input.units ?? []) {
      if (u.unitId === input.baseUnitId) {
        throw badRequest('Base unit does not need a conversion', 'product.units');
      }
      const unit = await db('units').where({ id: u.unitId }).first();
      if (!unit) throw badRequest('Unit not found', 'product.units');
    }

    if (initialStock.supplierId === null && !initialStock.supplierName?.trim()) {
      // No supplier is allowed; the purchase will be recorded without one.
    }

    const stockUnitId = initialStock.unitId ?? input.baseUnitId;
    const stockFactor =
      stockUnitId === input.baseUnitId
        ? 1
        : input.units?.find((u) => u.unitId === stockUnitId)?.factor;
    if (!stockFactor) {
      throw badRequest('Add this packaging to the product first', 'initialStock.unitId');
    }
    const initialCostPerBase = roundUnitCost(
      initialStock.costPerUnit !== undefined
        ? initialStock.costPerUnit / stockFactor
        : (initialStock.costPerBase ?? 0)
    );

    const result = await db.transaction(async (trx) => {
      let supplierId = initialStock.supplierId ?? null;
      if (supplierId) {
        const supplier = await trx('suppliers').where({ id: supplierId }).first();
        if (!supplier) throw badRequest('Supplier not found', 'initialStock.supplierId');
      } else if (initialStock.supplierName?.trim()) {
        const supplierRows = (await trx('suppliers')
          .insert({ name: initialStock.supplierName.trim() })
          .returning('*')) as Record<string, unknown>[];
        supplierId = supplierRows[0]!.id as string;
      }

      const productRows = (await trx('products')
        .insert({
          name: input.name,
          sku: input.sku ?? null,
          barcode: input.barcode ?? null,
          category_id: input.categoryId ?? null,
          segment: input.segment ?? null,
          variant: input.variant ?? null,
          base_unit_id: input.baseUnitId,
          cost_per_base: initialCostPerBase,
          price_per_base: input.pricePerBase,
          reorder_level_base: input.reorderLevelBase ?? 0,
          expiry_date: input.expiryDate ?? null,
          is_active: input.isActive ?? true
        })
        .returning('*')) as Record<string, unknown>[];
      const created = productRows[0]!;

      if (input.units?.length) {
        await trx('product_units').insert(
          input.units.map((u) => ({
            product_id: created.id,
            unit_id: u.unitId,
            factor: u.factor,
            price_override: u.priceOverride ?? null
          }))
        );
      }

      const purchase = await createPurchase(trx, user, {
        supplierId,
        deviceId: req.auth!.device?.id ?? null,
        purchasedAt: initialStock.purchaseDate,
        reference: initialStock.reference ?? null,
        notes: 'Initial stock on product creation',
        paidVia: initialStock.paidVia ?? null,
        amountPaid: initialStock.amountPaid,
        items: [
          {
            productId: created.id as string,
            unitId: stockUnitId,
            qty: initialStock.quantity,
            costPerUnit: initialStock.costPerUnit,
            costPerBase: initialStock.costPerBase
          }
        ]
      });

      await writeAudit(trx, {
        userId: user.id,
        action: 'product.created',
        entity: 'products',
        entityId: created.id as string,
        details: {
          name: input.name,
          pricePerBase: input.pricePerBase,
          costPerBase: initialCostPerBase,
          initialStock: initialStock.quantity,
          purchaseId: (purchase as Record<string, unknown>).id
        }
      });

      return { product: created, purchase, supplierId };
    });

    const [hydrated] = await hydrate([result.product]);
    const supplierRow = result.supplierId
      ? ((await db('suppliers').where({ id: result.supplierId }).first()) as
          | Record<string, unknown>
          | undefined)
      : undefined;

    res.status(201).json({
      product: hydrated,
      purchase: result.purchase,
      supplier: supplierRow ? camelize(supplierRow) : null
    });
  })
);

productsRouter.get(
  '/:id/batches',
  authRequired,
  requirePermission('stock.view'),
  asyncHandler(async (req: Request, res: Response) => {
    await getProduct(db, req.params.id as string);
    res.json({ batches: await listProductBatches(db, req.params.id as string) });
  })
);

productsRouter.get(
  '/:id/price-history',
  authRequired,
  requirePermission('stock.view'),
  asyncHandler(async (req: Request, res: Response) => {
    await getProduct(db, req.params.id as string);
    res.json({ history: await listProductPriceHistory(req.params.id as string) });
  })
);

productsRouter.patch(
  '/:id/prices',
  authRequired,
  requirePermission('prices.edit'),
  validateBody(priceUpdateSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.auth!.user;
    const body = req.body as z.infer<typeof priceUpdateSchema>;
    const existing = await getProduct(db, req.params.id as string);

    const changes = await db.transaction(async (trx) => {
      const patch: Record<string, unknown> = { updated_at: trx.fn.now() };
      const history: Array<{
        priceType: 'selling' | 'purchase' | 'selling_unit';
        productUnitId: string | null;
        unitSymbol: string | null;
        oldPrice: number | null;
        newPrice: number | null;
      }> = [];

      if (body.pricePerBase !== undefined && body.pricePerBase !== existing.price_per_base) {
        patch.price_per_base = body.pricePerBase;
        history.push({
          priceType: 'selling',
          productUnitId: null,
          unitSymbol: null,
          oldPrice: existing.price_per_base,
          newPrice: body.pricePerBase
        });
      }
      if (body.costPerBase !== undefined && body.costPerBase !== existing.cost_per_base) {
        patch.cost_per_base = body.costPerBase;
        history.push({
          priceType: 'purchase',
          productUnitId: null,
          unitSymbol: null,
          oldPrice: existing.cost_per_base,
          newPrice: body.costPerBase
        });
      }

      for (const entry of body.unitPrices ?? []) {
        if (entry.unitId === existing.base_unit_id) continue;
        const conversion = (await trx('product_units as pu')
          .join('units as u', 'u.id', 'pu.unit_id')
          .where('pu.product_id', existing.id)
          .where('pu.unit_id', entry.unitId)
          .select('pu.id', 'pu.price_override', 'u.symbol')
          .first()) as
          | { id: string; price_override: number | null; symbol: string }
          | undefined;
        if (!conversion) throw badRequest('Unit is not configured for this product', 'unitPrices');
        const oldOverride =
          conversion.price_override === null || conversion.price_override === undefined
            ? null
            : Number(conversion.price_override);
        if (oldOverride === entry.priceOverride) continue;

        await trx('product_units')
          .where({ id: conversion.id })
          .update({ price_override: entry.priceOverride, updated_at: trx.fn.now() });

        history.push({
          priceType: 'selling_unit',
          productUnitId: conversion.id,
          unitSymbol: conversion.symbol,
          oldPrice: conversion.price_override,
          newPrice: entry.priceOverride
        });
      }

      if (history.length === 0) throw badRequest('No price change supplied');

      await trx('products').where({ id: existing.id }).update(patch);
      for (const entry of history) {
        await recordPriceHistory(trx, {
          productId: existing.id,
          productName: existing.name,
          priceType: entry.priceType,
          productUnitId: entry.productUnitId,
          unitSymbol: entry.unitSymbol,
          oldPrice: entry.oldPrice,
          newPrice: entry.newPrice,
          reason: body.reason ?? null,
          userId: user.id
        });
      }

      await writeAudit(trx, {
        userId: user.id,
        action: 'product.prices_updated',
        entity: 'products',
        entityId: existing.id,
        details: {
          reason: body.reason ?? null,
          changes: history.map((entry) => ({
            priceType: entry.priceType,
            unitSymbol: entry.unitSymbol,
            from: entry.oldPrice,
            to: entry.newPrice
          }))
        }
      });

      return history;
    });

    const product = await loadProductResponse(existing.id);
    res.json({ product, changes });
  })
);

productsRouter.patch(
  '/:id',
  authRequired,
  requireOwner,
  validateBody(updateSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.auth!.user;
    const body = req.body as z.infer<typeof updateSchema>;
    const existing = await getProduct(db, req.params.id as string);

    if (body.baseUnitId) {
      const baseUnit = await db('units').where({ id: body.baseUnitId }).first();
      if (!baseUnit || !baseUnit.is_base) {
        throw badRequest('Base unit must be piece, gram or millilitre', 'baseUnitId');
      }
    }
    if (body.categoryId) {
      const category = await db('categories').where({ id: body.categoryId }).first();
      if (!category) throw badRequest('Category not found', 'categoryId');
    }

    const updated = await db.transaction(async (trx) => {
      const patch: Record<string, unknown> = { updated_at: trx.fn.now() };
      const map: Record<string, string> = {
        name: 'name',
        sku: 'sku',
        barcode: 'barcode',
        categoryId: 'category_id',
        segment: 'segment',
        variant: 'variant',
        baseUnitId: 'base_unit_id',
        costPerBase: 'cost_per_base',
        pricePerBase: 'price_per_base',
        reorderLevelBase: 'reorder_level_base',
        expiryDate: 'expiry_date',
        isActive: 'is_active'
      };
      for (const [camel, column] of Object.entries(map)) {
        if (body[camel as keyof typeof body] !== undefined) {
          patch[column] = body[camel as keyof typeof body];
        }
      }
      const rows = (await trx('products')
        .where({ id: existing.id })
        .update(patch)
        .returning('*')) as Record<string, unknown>[];

      if (body.units) {
        const conversions = body.units.filter((u) => u.unitId !== (body.baseUnitId ?? existing.base_unit_id));
        // Update in place so a unit keeps its id: devices hold copies by id, and
        // price history points at it. Removed units leave a tombstone for sync.
        const removed = (await trx('product_units')
          .where({ product_id: existing.id })
          .whereNotIn('unit_id', conversions.map((u) => u.unitId))
          .delete()
          .returning('id')) as Array<{ id: string }>;
        if (removed.length) {
          await trx('sync_deletions')
            .insert(removed.map((row) => ({ entity: 'product_units', entity_id: row.id })))
            .onConflict(['entity', 'entity_id'])
            .merge({ deleted_at: trx.fn.now() });
        }
        if (conversions.length) {
          await trx('product_units')
            .insert(
              conversions.map((u) => ({
                product_id: existing.id,
                unit_id: u.unitId,
                factor: u.factor,
                price_override: u.priceOverride ?? null
              }))
            )
            .onConflict(['product_id', 'unit_id'])
            .merge({
              factor: trx.raw('excluded.factor'),
              price_override: trx.raw('excluded.price_override'),
              updated_at: trx.fn.now()
            });
        }
      }

      if (body.pricePerBase !== undefined && body.pricePerBase !== existing.price_per_base) {
        await recordPriceHistory(trx, {
          productId: existing.id,
          productName: existing.name,
          priceType: 'selling',
          oldPrice: existing.price_per_base,
          newPrice: body.pricePerBase,
          reason: body.reason ?? null,
          userId: user.id
        });
        await writeAudit(trx, {
          userId: user.id,
          action: 'product.price_change',
          entity: 'products',
          entityId: existing.id,
          details: {
            field: 'price_per_base',
            from: existing.price_per_base,
            to: body.pricePerBase
          }
        });
      }
      if (body.costPerBase !== undefined && body.costPerBase !== existing.cost_per_base) {
        await recordPriceHistory(trx, {
          productId: existing.id,
          productName: existing.name,
          priceType: 'purchase',
          oldPrice: existing.cost_per_base,
          newPrice: body.costPerBase,
          reason: body.reason ?? null,
          userId: user.id
        });
        await writeAudit(trx, {
          userId: user.id,
          action: 'product.cost_change',
          entity: 'products',
          entityId: existing.id,
          details: {
            field: 'cost_per_base',
            from: existing.cost_per_base,
            to: body.costPerBase
          }
        });
      }
      return rows[0]!;
    });

    const product = await loadProductResponse(updated.id as string);
    res.json({ product });
  })
);

productsRouter.delete(
  '/:id',
  authRequired,
  requireOwner,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.auth!.user;
    const existing = await getProduct(db, req.params.id as string);
    await db.transaction(async (trx) => {
      await trx('products')
        .where({ id: existing.id })
        .update({ deleted_at: trx.fn.now(), is_active: false, updated_at: trx.fn.now() });
      await writeAudit(trx, {
        userId: user.id,
        action: 'product.deleted',
        entity: 'products',
        entityId: existing.id,
        details: { name: existing.name }
      });
    });
    res.status(204).end();
  })
);

export const categoriesRouter = Router();

const categorySchema = z.object({
  name: z.string().min(1).max(80),
  color: z.string().max(20).nullable().optional()
});

categoriesRouter.get(
  '/',
  authRequired,
  asyncHandler(async (_req: Request, res: Response) => {
    const rows = (await db('categories').orderBy('name')) as Record<string, unknown>[];
    res.json({ categories: rows.map((r) => camelize(r)) });
  })
);

categoriesRouter.post(
  '/',
  authRequired,
  requireOwner,
  validateBody(categorySchema),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof categorySchema>;
    const rows = (await db('categories')
      .insert({ name: body.name, color: body.color ?? null })
      .returning('*')) as Record<string, unknown>[];
    res.status(201).json({ category: camelize(rows[0]) });
  })
);

categoriesRouter.patch(
  '/:id',
  authRequired,
  requireOwner,
  validateBody(categorySchema.partial()),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as Partial<z.infer<typeof categorySchema>>;
    const rows = (await db('categories')
      .where({ id: req.params.id })
      .update({ ...body, updated_at: db.fn.now() })
      .returning('*')) as Record<string, unknown>[];
    if (!rows[0]) throw notFound('Category not found');
    res.json({ category: camelize(rows[0]) });
  })
);

categoriesRouter.delete(
  '/:id',
  authRequired,
  requireOwner,
  asyncHandler(async (req: Request, res: Response) => {
    const deleted = await db('categories').where({ id: req.params.id }).del();
    if (!deleted) throw notFound('Category not found');
    res.status(204).end();
  })
);

export const unitsRouter = Router();

unitsRouter.get(
  '/',
  authRequired,
  asyncHandler(async (_req: Request, res: Response) => {
    const rows = (await db('units').orderBy('name')) as Record<string, unknown>[];
    res.json({ units: rows.map((r) => camelize(r)) });
  })
);
