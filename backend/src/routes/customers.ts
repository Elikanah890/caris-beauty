import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db';
import type { Request, Response } from 'express';
import { asyncHandler, badRequest, conflict, notFound } from '../lib/errors';
import { camelize } from '../lib/case';
import { normalizedPhone } from '../lib/ids';
import { authRequired, requireOwner, requirePermission } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { writeAudit } from '../lib/audit';
import { TENDERS } from '../services/sales';

export const customersRouter = Router();

const customerSchema = z.object({
  name: z.string().min(1).max(120),
  phone: z.string().max(20).nullable().optional(),
  email: z.string().email().max(160).nullable().optional(),
  creditLimit: z.coerce.number().int().min(0).optional(),
  notes: z.string().max(300).nullable().optional(),
  isActive: z.boolean().optional()
});

function normalizeOptionalPhone(phone: string | null | undefined) {
  if (!phone) return null;
  const normalized = normalizedPhone(phone);
  if (!normalized) throw badRequest('Phone must look like +255712345678 or 0712345678', 'phone');
  return normalized;
}

customersRouter.get(
  '/',
  authRequired,
  asyncHandler(async (_req: Request, res: Response) => {
    const rows = (await db('customers')
      .whereNull('deleted_at')
      .orderBy('name')) as Record<string, unknown>[];
    const ids = rows.map((r) => r.id as string);
    const credits = ids.length
      ? ((await db('payments as pay')
          .join('sales as s', 's.id', 'pay.sale_id')
          .whereIn('s.customer_id', ids)
          .where('pay.tender', 'credit')
          .where('s.status', 'completed')
          .where('pay.is_reversed', false)
          .groupBy('s.customer_id')
          .select('s.customer_id')
          .sum({ credit: 'pay.amount' })) as Record<string, unknown>[])
      : [];
    const creditByCustomer = new Map(credits.map((c) => [c.customer_id as string, Number(c.credit)]));

    res.json({
      customers: rows.map((r) => ({
        ...(camelize(r) as Record<string, unknown>),
        creditOwed: creditByCustomer.get(r.id as string) ?? 0
      }))
    });
  })
);

customersRouter.post(
  '/',
  authRequired,
  requireOwner,
  validateBody(customerSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof customerSchema>;
    const rows = (await db('customers')
      .insert({
        name: body.name,
        phone: normalizeOptionalPhone(body.phone),
        email: body.email ?? null,
        credit_limit: body.creditLimit ?? 0,
        notes: body.notes ?? null,
        is_active: body.isActive ?? true
      })
      .returning('*')) as Record<string, unknown>[];
    res.status(201).json({ customer: camelize(rows[0]) });
  })
);

customersRouter.patch(
  '/:id',
  authRequired,
  requireOwner,
  validateBody(customerSchema.partial()),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as Partial<z.infer<typeof customerSchema>>;
    const patch: Record<string, unknown> = { updated_at: db.fn.now() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.phone !== undefined) patch.phone = normalizeOptionalPhone(body.phone);
    if (body.email !== undefined) patch.email = body.email;
    if (body.creditLimit !== undefined) patch.credit_limit = body.creditLimit;
    if (body.notes !== undefined) patch.notes = body.notes;
    if (body.isActive !== undefined) patch.is_active = body.isActive;
    const rows = (await db('customers')
      .where({ id: req.params.id })
      .whereNull('deleted_at')
      .update(patch)
      .returning('*')) as Record<string, unknown>[];
    if (!rows[0]) throw notFound('Customer not found');
    res.json({ customer: camelize(rows[0]) });
  })
);

customersRouter.delete(
  '/:id',
  authRequired,
  requireOwner,
  asyncHandler(async (req: Request, res: Response) => {
    const rows = (await db('customers')
      .where({ id: req.params.id })
      .whereNull('deleted_at')
      .update({ deleted_at: db.fn.now(), is_active: false, updated_at: db.fn.now() })
      .returning('id')) as Record<string, unknown>[];
    if (!rows[0]) throw notFound('Customer not found');
    res.status(204).end();
  })
);

const debtCorrectionSchema = z
  .object({
    action: z.enum(['change_tender', 'void']),
    tender: z.enum(TENDERS).optional(),
    reference: z.string().max(120).nullable().optional(),
    reason: z.string().min(3, 'Enter a reason for this correction').max(300)
  })
  .superRefine((value, ctx) => {
    if (value.action !== 'change_tender') return;
    if (!value.tender) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['tender'],
        message: 'Choose the correct payment method'
      });
    } else if (value.tender === 'credit') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['tender'],
        message: 'Choose a non-credit payment method'
      });
    }
  });

customersRouter.get(
  '/:id/debts',
  authRequired,
  requirePermission('debts.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    const customer = (await db('customers')
      .where({ id: req.params.id })
      .whereNull('deleted_at')
      .first()) as Record<string, unknown> | undefined;
    if (!customer) throw notFound('Customer not found');

    const payments = (await db('payments as p')
      .join('sales as s', 's.id', 'p.sale_id')
      .where('s.customer_id', req.params.id)
      .where('s.status', 'completed')
      .select(
        'p.id',
        'p.sale_id',
        'p.amount',
        'p.tender',
        'p.reference',
        'p.is_reversed',
        'p.created_at',
        'p.updated_at',
        's.receipt_no',
        's.sold_at'
      )
      .orderBy('s.sold_at', 'desc')) as Record<string, unknown>[];

    const corrections = (await db('debt_corrections as dc')
      .leftJoin('users as u', 'u.id', 'dc.user_id')
      .where('dc.customer_id', req.params.id)
      .select('dc.*', 'u.name as user_name')
      .orderBy('dc.created_at', 'desc')) as Record<string, unknown>[];

    const correctedIds = new Set(corrections.map((row) => row.payment_id as string));
    const entries = payments.filter(
      (payment) => payment.tender === 'credit' || correctedIds.has(payment.id as string)
    );
    const outstanding = entries
      .filter((payment) => payment.tender === 'credit' && !payment.is_reversed)
      .reduce((sum, payment) => sum + Number(payment.amount), 0);

    res.json({
      customer: camelize(customer),
      outstanding,
      entries: entries.map((entry) => camelize(entry)),
      corrections: corrections.map((entry) => camelize(entry))
    });
  })
);

customersRouter.post(
  '/:id/debts/:paymentId/correct',
  authRequired,
  requirePermission('debts.manage'),
  validateBody(debtCorrectionSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.auth!.user;
    const body = req.body as z.infer<typeof debtCorrectionSchema>;

    const result = await db.transaction(async (trx) => {
      const payment = (await trx('payments')
        .where({ id: req.params.paymentId as string })
        .forUpdate()
        .first()) as
        | {
            id: string;
            sale_id: string;
            tender: string;
            amount: number;
            reference: string | null;
            is_reversed: boolean;
          }
        | undefined;
      if (!payment) throw notFound('Credit payment not found');

      const sale = (await trx('sales')
        .where({ id: payment.sale_id })
        .first()) as
        | { id: string; customer_id: string | null; status: string; receipt_no: string }
        | undefined;
      if (!sale || sale.customer_id !== req.params.id) {
        throw notFound('Credit payment not found for this customer');
      }
      if (sale.status !== 'completed') {
        throw conflict('SALE_NOT_ACTIVE', 'Only completed sales can have debts corrected');
      }
      if (payment.tender !== 'credit') {
        throw conflict('NOT_A_CREDIT_PAYMENT', 'This payment is not a credit record');
      }
      if (payment.is_reversed) {
        throw conflict('ALREADY_REVERSED', 'This debt has already been cancelled');
      }

      const patch: Record<string, unknown> = { updated_at: trx.fn.now() };
      if (body.action === 'change_tender') {
        patch.tender = body.tender;
        if (body.reference !== undefined) patch.reference = body.reference;
      } else {
        patch.is_reversed = true;
      }
      const updatedRows = (await trx('payments')
        .where({ id: payment.id })
        .update(patch)
        .returning('*')) as Record<string, unknown>[];

      const correctionRows = (await trx('debt_corrections')
        .insert({
          customer_id: req.params.id,
          sale_id: sale.id,
          payment_id: payment.id,
          action: body.action,
          old_tender: payment.tender,
          new_tender: body.action === 'change_tender' ? body.tender : null,
          amount: payment.amount,
          reason: body.reason,
          user_id: user.id
        })
        .returning('*')) as Record<string, unknown>[];

      await writeAudit(trx, {
        userId: user.id,
        action: body.action === 'void' ? 'debt.voided' : 'debt.corrected',
        entity: 'customers',
        entityId: req.params.id,
        details: {
          paymentId: payment.id,
          saleId: sale.id,
          receiptNo: sale.receipt_no,
          amount: payment.amount,
          oldTender: payment.tender,
          newTender: body.action === 'change_tender' ? body.tender : null,
          reason: body.reason
        }
      });

      const outstandingRow = (await trx('payments as p')
        .join('sales as s', 's.id', 'p.sale_id')
        .where('s.customer_id', req.params.id)
        .where('s.status', 'completed')
        .where('p.tender', 'credit')
        .where('p.is_reversed', false)
        .sum({ amount: 'p.amount' })
        .first()) as { amount: string | null } | undefined;

      return {
        payment: camelize(updatedRows[0]),
        correction: camelize(correctionRows[0]),
        outstanding: Number(outstandingRow?.amount ?? 0)
      };
    });

    res.json(result);
  })
);

export const suppliersRouter = Router();

const supplierSchema = z.object({
  name: z.string().min(2).max(120),
  phone: z.string().max(20).nullable().optional(),
  email: z.string().email().max(160).nullable().optional(),
  address: z.string().max(200).nullable().optional()
});

suppliersRouter.get(
  '/',
  authRequired,
  asyncHandler(async (_req: Request, res: Response) => {
    const rows = (await db('suppliers').whereNull('deleted_at').orderBy('name')) as Record<
      string,
      unknown
    >[];
    res.json({ suppliers: rows.map((r) => camelize(r)) });
  })
);

suppliersRouter.post(
  '/',
  authRequired,
  requireOwner,
  validateBody(supplierSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof supplierSchema>;
    const rows = (await db('suppliers')
      .insert({
        name: body.name,
        phone: normalizeOptionalPhone(body.phone),
        email: body.email ?? null,
        address: body.address ?? null
      })
      .returning('*')) as Record<string, unknown>[];
    res.status(201).json({ supplier: camelize(rows[0]) });
  })
);
