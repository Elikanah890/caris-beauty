'use client';

import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useLiveQuery } from 'dexie-react-hooks';
import { Loader2, PackagePlus, Plus } from 'lucide-react';
import { Dialog } from '../ui/dialog';
import { Button } from '../ui/button';
import { Input, Label, Select } from '../ui/input';
import { toast } from '../ui/toast';
import { PackagingEditor } from './packaging-editor';
import {
  FULLY_PAID_CASH,
  PaymentFields,
  resolvePayment,
  type PaymentDraft
} from '../purchases/payment-fields';
import { PurchaseReceiptDialog } from '../purchases/purchase-receipt';
import { useCatalog, type CatalogProduct } from '@/lib/hooks';
import { useAuthStore } from '@/store/auth-store';
import { db } from '@/lib/db';
import { apiRequest } from '@/lib/api';
import { pullAll, requestSync } from '@/lib/sync';
import { recordAdjustment, recordPurchase, LocalRuleError } from '@/lib/repo';
import { can } from '@/lib/permissions';
import { defaultChoice, roundTZS, stockDisplay } from '@/lib/pricing';
import { formatQty, formatTZS } from '@/lib/format';
import { bulkUnitFor, formatBaseQty, productLabel, resolvePackaging, type PackagingRow } from '@/lib/packaging';
import { t } from '@/lib/strings';

const productSchema = z
  .object({
    name: z.string().min(1, 'Product name is required'),
    sku: z.string().optional(),
    barcode: z.string().optional(),
    categoryId: z.string().optional(),
    segment: z.string().optional(),
    variant: z.string().optional(),
    baseUnitId: z.string().min(1, 'Choose a base unit'),
    // Per kilogram / litre for goods counted in grams / millilitres.
    sellingPrice: z.coerce.number().int().min(0),
    reorderLevel: z.coerce.number().min(0).default(0),
    expiryDate: z.string().optional(),
    supplierId: z.string().optional(),
    supplierName: z.string().optional(),
    reference: z.string().optional(),
    quantity: z.coerce.number().positive('Quantity must be greater than zero'),
    stockUnitId: z.string().optional(),
    costPerUnit: z.coerce.number().int('Use whole TZS').positive('Cost must be greater than zero'),
    purchaseDate: z.string().optional()
  })
  .refine(
    (values) => values.supplierId !== '__new__' || Boolean(values.supplierName?.trim()),
    { message: 'Enter the new supplier name', path: ['supplierName'] }
  );

type ProductForm = z.infer<typeof productSchema>;

export function CreateProductDialog({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const catalog = useCatalog();
  const user = useAuthStore((state) => state.user);
  const [error, setError] = useState<string | null>(null);
  const [newCategory, setNewCategory] = useState('');
  const [showNewCategory, setShowNewCategory] = useState(false);
  const [savingCategory, setSavingCategory] = useState(false);
  const baseUnits = (catalog?.units ?? []).filter((unit) => unit.isBase);
  const units = catalog?.units ?? [];
  const [packaging, setPackaging] = useState<PackagingRow[]>([]);
  const [payment, setPayment] = useState<PaymentDraft>(FULLY_PAID_CASH);
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const segments = [...new Set((catalog?.products ?? []).map((entry) => entry.segment).filter(Boolean))] as string[];

  const suppliers = useLiveQuery(() => db.suppliers.filter((supplier) => !supplier.deletedAt).toArray(), []);
  const today = new Date().toISOString().slice(0, 10);

  const form = useForm<ProductForm>({
    resolver: zodResolver(productSchema),
    defaultValues: {
      name: '',
      segment: '',
      variant: '',
      baseUnitId: '00000000-0000-4000-8000-000000000001',
      sellingPrice: 0,
      reorderLevel: 0,
      supplierId: '',
      supplierName: '',
      reference: '',
      quantity: 1,
      stockUnitId: '',
      costPerUnit: 0,
      purchaseDate: today
    }
  });
  const { register, handleSubmit, formState, reset, setValue, watch } = form;
  const baseUnitId = watch('baseUnitId');
  const baseUnit = units.find((unit) => unit.id === baseUnitId);
  const quantity = watch('quantity');
  const initialCost = watch('costPerUnit');
  const supplierId = watch('supplierId');
  const initialTotal = Math.max(0, Math.round((Number(quantity) || 0) * (Number(initialCost) || 0)));

  // Goods counted in grams are sold and bought per kilogram (litre for ml).
  const bulkUnit = bulkUnitFor(baseUnit, units);
  const everydayUnit = bulkUnit ?? baseUnit;
  const everydayFactor = bulkUnit ? 1000 : 1;
  const packagingResult = resolvePackaging(packaging, baseUnitId, units);
  const stockUnitOptions = units.filter(
    (unit) =>
      unit.id === everydayUnit?.id || packagingResult.units.some((entry) => entry.unitId === unit.id)
  );
  const stockUnit =
    stockUnitOptions.find((unit) => unit.id === watch('stockUnitId')) ?? everydayUnit;
  const stockUnitFactor =
    packagingResult.units.find((entry) => entry.unitId === stockUnit?.id)?.factor ?? everydayFactor;

  useEffect(() => {
    if (!open) return;
    reset({
      name: '',
      segment: '',
      variant: '',
      baseUnitId: '00000000-0000-4000-8000-000000000001',
      sellingPrice: 0,
      reorderLevel: 0,
      supplierId: '',
      supplierName: '',
      reference: '',
      quantity: 1,
      stockUnitId: '',
      costPerUnit: 0,
      purchaseDate: new Date().toISOString().slice(0, 10)
    });
    setPackaging([]);
    setPayment(FULLY_PAID_CASH);
    setError(null);
  }, [open, reset]);

  const createCategory = async () => {
    if (!newCategory.trim()) return;
    setSavingCategory(true);
    try {
      const res = await apiRequest<{ category: { id: string; name: string; color?: string } }>(
        '/categories',
        { method: 'POST', body: { name: newCategory.trim() } }
      );
      await db.categories.put({
        id: res.category.id,
        name: res.category.name,
        color: res.category.color ?? null,
        updatedAt: new Date().toISOString()
      });
      setValue('categoryId', res.category.id);
      setNewCategory('');
      setShowNewCategory(false);
      toast.success('Category created');
    } catch (err) {
      toast.error('Could not create category', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingCategory(false);
    }
  };

  const onSubmit = async (values: ProductForm) => {
    if (!navigator.onLine) {
      setError('Adding products needs internet. Stock-in and adjustments still work offline.');
      return;
    }
    if (!user || !can(user, 'stock.receive')) {
      setError('You need the stock.receive permission to add products.');
      return;
    }
    if (packagingResult.error) {
      setError(packagingResult.error);
      return;
    }
    const paid = resolvePayment(payment, initialTotal);
    if (paid.error) {
      setError(paid.error);
      return;
    }
    setError(null);
    try {
      let conversions = packagingResult.units;
      let pricePerBase = values.sellingPrice;
      if (bulkUnit) {
        // Keep the exact kilogram price. The per-gram price is a whole shilling,
        // and at least 1 so that weighing out a few grams is never free.
        const own = conversions.find((entry) => entry.unitId === bulkUnit.id)?.priceOverride;
        const bulkPrice = own ?? values.sellingPrice;
        pricePerBase = bulkPrice > 0 ? Math.max(1, Math.round(bulkPrice / everydayFactor)) : 0;
        conversions = [
          { unitId: bulkUnit.id, factor: everydayFactor, priceOverride: bulkPrice },
          ...conversions
            .filter((entry) => entry.unitId !== bulkUnit.id)
            .map((entry) => ({
              ...entry,
              priceOverride:
                entry.priceOverride ?? Math.round((bulkPrice * entry.factor) / everydayFactor)
            }))
        ];
      }
      const supplierIsNew = values.supplierId === '__new__';
      const created = await apiRequest<{ purchase: { id: string } }>('/products/with-stock', {
        method: 'POST',
        body: {
          product: {
            name: values.name,
            sku: values.sku || null,
            barcode: values.barcode || null,
            categoryId: values.categoryId || null,
            segment: values.segment || null,
            variant: values.variant || null,
            baseUnitId: values.baseUnitId,
            pricePerBase,
            reorderLevelBase: Math.round(values.reorderLevel * everydayFactor),
            expiryDate: values.expiryDate || null,
            units: conversions
          },
          initialStock: {
            supplierId: supplierIsNew ? null : values.supplierId || null,
            supplierName: supplierIsNew ? values.supplierName?.trim() : null,
            reference: values.reference?.trim() || null,
            quantity: values.quantity,
            unitId: stockUnit?.id ?? values.baseUnitId,
            costPerUnit: values.costPerUnit,
            paidVia: paid.paidVia,
            amountPaid: paid.amountPaid,
            purchaseDate: values.purchaseDate
              ? new Date(`${values.purchaseDate}T12:00:00`).toISOString()
              : new Date().toISOString()
          }
        }
      });
      // The product is already saved on the server. A refresh hiccup must not
      // look like a failed save (which would tempt the user to create it twice).
      try {
        await pullAll();
        setReceiptId(created.purchase.id);
      } catch {
        requestSync(200);
      }
      toast.success('Product added with initial stock', values.name);
      requestSync(200);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add product');
    }
  };

  return (
    <>
    <PurchaseReceiptDialog purchaseId={receiptId} onClose={() => setReceiptId(null)} />
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add product"
      description="Create the product and record its first stock purchase in one step."
      size="lg"
    >
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="product-name">Product name</Label>
            <Input id="product-name" placeholder="e.g. Sugar" autoFocus {...register('name')} />
            {formState.errors.name && (
              <p className="mt-1 text-xs font-medium text-berry">{formState.errors.name.message}</p>
            )}
          </div>
          <div>
            <Label htmlFor="sku">SKU (optional)</Label>
            <Input id="sku" placeholder="SUG-001" {...register('sku')} />
          </div>
          <div>
            <Label htmlFor="barcode">Barcode (optional)</Label>
            <Input id="barcode" placeholder="Scan or type" {...register('barcode')} />
          </div>
          <div>
            <Label htmlFor="segment">Segment (optional)</Label>
            <Input id="segment" list="segments" placeholder="e.g. Grains, Beverages" {...register('segment')} />
            <datalist id="segments">
              {segments.map((segment) => (
                <option key={segment} value={segment} />
              ))}
            </datalist>
          </div>
          <div>
            <Label htmlFor="variant">Variant (optional)</Label>
            <Input id="variant" placeholder="e.g. 500ml, Large" {...register('variant')} />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="category">Category</Label>
            <div className="flex gap-1.5">
              <Select id="category" {...register('categoryId')}>
                <option value="">Uncategorised</option>
                {(catalog?.categories ?? []).map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </Select>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="shrink-0"
                onClick={() => setShowNewCategory((value) => !value)}
                aria-label="Add category"
              >
                <Plus size={15} />
              </Button>
            </div>
            {showNewCategory && (
              <div className="mt-2 flex gap-1.5">
                <Input
                  value={newCategory}
                  onChange={(event) => setNewCategory(event.target.value)}
                  placeholder="New category"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={savingCategory}
                  onClick={() => void createCategory()}
                >
                  {savingCategory ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Add'}
                </Button>
              </div>
            )}
          </div>
          <div>
            <Label htmlFor="baseUnit">Base unit</Label>
            <Select id="baseUnit" {...register('baseUnitId')}>
              {baseUnits.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.name} ({unit.symbol})
                </option>
              ))}
            </Select>
            <p className="mt-1 text-[10px] text-muted">
              Choose gram for goods sold by weight, millilitre for liquids, piece for everything else.
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-line bg-cream/50 p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="sellingPrice">Selling price per {everydayUnit?.symbol ?? 'unit'}</Label>
              <Input
                id="sellingPrice"
                type="number"
                min={0}
                step={1}
                {...register('sellingPrice')}
              />
            </div>
            <div>
              <Label htmlFor="reorder">Reorder level ({everydayUnit?.symbol ?? 'unit'})</Label>
              <Input
                id="reorder"
                type="number"
                min={0}
                step="any"
                {...register('reorderLevel')}
              />
            </div>
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-muted">
            Money is whole TZS. The buying cost is entered in the initial stock purchase below.
          </p>
        </div>

        <div>
          <Label htmlFor="expiry">Expiry date (optional)</Label>
          <Input id="expiry" type="date" {...register('expiryDate')} />
        </div>

        <PackagingEditor rows={packaging} onChange={setPackaging} baseUnitId={baseUnitId} units={units} />

        <div className="rounded-2xl border border-brand-200 bg-brand-50/40 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-ink">Initial stock purchase</p>
              <p className="text-[10px] text-muted">
                Required — records the purchase and adds stock in one step.
              </p>
            </div>
            <span className="shrink-0 rounded-lg bg-white px-2 py-1 text-[10px] font-semibold text-brand-700">
              {formatTZS(initialTotal)}
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="supplier">Supplier</Label>
              <Select id="supplier" {...register('supplierId')}>
                <option value="">No supplier</option>
                {(suppliers ?? []).map((supplier) => (
                  <option key={supplier.id} value={supplier.id}>
                    {supplier.name}
                  </option>
                ))}
                <option value="__new__">+ Add New Supplier</option>
              </Select>
              {supplierId === '__new__' && (
                <div className="mt-2">
                  <Input placeholder="Supplier name" {...register('supplierName')} />
                  {formState.errors.supplierName && (
                    <p className="mt-1 text-xs font-medium text-berry">
                      {formState.errors.supplierName.message}
                    </p>
                  )}
                </div>
              )}
            </div>
            <div>
              <Label htmlFor="purchaseDate">Purchase date</Label>
              <Input id="purchaseDate" type="date" {...register('purchaseDate')} />
            </div>
            <div>
              <Label htmlFor="quantity">Quantity</Label>
              <div className="flex gap-1.5">
                <Input id="quantity" type="number" min={0} step="any" {...register('quantity')} />
                <Select
                  aria-label="Quantity unit"
                  className="w-28 shrink-0"
                  value={stockUnit?.id ?? ''}
                  onChange={(event) => setValue('stockUnitId', event.target.value)}
                >
                  {stockUnitOptions.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </Select>
              </div>
              {stockUnit && stockUnit.id !== everydayUnit?.id && (
                <p className="mt-1 text-[10px] text-muted">
                  = {formatQty(((Number(quantity) || 0) * stockUnitFactor) / everydayFactor)}{' '}
                  {everydayUnit?.symbol} into stock
                </p>
              )}
              {formState.errors.quantity && (
                <p className="mt-1 text-xs font-medium text-berry">
                  {formState.errors.quantity.message}
                </p>
              )}
            </div>
            <div>
              <Label htmlFor="costPerUnit">Cost per {stockUnit?.symbol ?? 'unit'}</Label>
              <Input id="costPerUnit" type="number" min={1} step={1} {...register('costPerUnit')} />
              {formState.errors.costPerUnit && (
                <p className="mt-1 text-xs font-medium text-berry">
                  {formState.errors.costPerUnit.message}
                </p>
              )}
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="initial-reference">Invoice number (optional)</Label>
              <Input id="initial-reference" {...register('reference')} />
            </div>
            <div className="sm:col-span-2">
              <PaymentFields value={payment} onChange={setPayment} total={initialTotal} idPrefix="initial-payment" />
            </div>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-[#f0cdd5] bg-[#fbecef] px-3 py-2 text-xs font-medium text-berry">
            {error}
          </div>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={formState.isSubmitting}>
            {formState.isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackagePlus size={15} />}
            Add product
          </Button>
        </div>
      </form>
    </Dialog>
    </>
  );
}

const stockInSchema = z.object({
  unitId: z.string().min(1, 'Choose a unit'),
  qty: z.coerce.number().positive('Quantity must be greater than zero'),
  costPerUnit: z.coerce.number().int().min(0),
  supplierId: z.string().optional(),
  reference: z.string().optional(),
  notes: z.string().optional()
});

type StockInForm = z.infer<typeof stockInSchema>;

export function StockInDialog({
  product,
  open,
  onOpenChange
}: {
  product: CatalogProduct | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const user = useAuthStore((state) => state.user);
  const device = useAuthStore((state) => state.device);
  const suppliers = useLiveQuery(() => db.suppliers.filter((s) => !s.deletedAt).toArray(), []);
  const [error, setError] = useState<string | null>(null);
  const primary = product ? defaultChoice(product.choices) : null;
  const [payment, setPayment] = useState<PaymentDraft>(FULLY_PAID_CASH);
  const [receiptId, setReceiptId] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    formState: { errors, isSubmitting }
  } = useForm<StockInForm>({
    resolver: zodResolver(stockInSchema),
    defaultValues: { unitId: primary?.unitId ?? '', qty: 1, costPerUnit: 0 }
  });

  const unitId = watch('unitId');
  const qty = watch('qty');
  const cost = watch('costPerUnit');
  const choice = product?.choices.find((entry) => entry.unitId === unitId) ?? primary;

  useEffect(() => {
    if (!open || !product || !primary) return;
    reset({
      unitId: primary.unitId,
      qty: 1,
      costPerUnit: Math.round(Number(product.costPerBase) * primary.factor),
      supplierId: '',
      reference: '',
      notes: ''
    });
    setPayment(FULLY_PAID_CASH);
    setError(null);
    // Once per opening: a background sync must not wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, product?.id, reset]);

  useEffect(() => {
    if (!choice || !product) return;
    setValue(
      'costPerUnit',
      Math.round(Number(product.costPerBase) * choice.factor)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unitId]);

  // Outside the form: the product is cleared as soon as the form closes.
  const receipt = <PurchaseReceiptDialog purchaseId={receiptId} onClose={() => setReceiptId(null)} />;
  if (!product || !choice) return receipt;

  const total = roundTZS((Number(qty) || 0) * (Number(cost) || 0));

  const onSubmit = async (values: StockInForm) => {
    if (!user) return;
    const paid = resolvePayment(payment, total);
    if (paid.error) {
      setError(paid.error);
      return;
    }
    setError(null);
    try {
      const saved = await recordPurchase({
        supplierId: values.supplierId || null,
        reference: values.reference || null,
        notes: values.notes || null,
        paidVia: paid.paidVia,
        amountPaid: paid.amountPaid,
        items: [
          {
            productId: product.id,
            unitId: values.unitId,
            qty: values.qty,
            costPerUnit: values.costPerUnit
          }
        ],
        user,
        device
      });
      toast.success('Stock received', `${formatQty(values.qty)} ${choice.unitSymbol} of ${product.name}`);
      setReceiptId(saved.id);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof LocalRuleError ? err.message : 'Could not receive stock');
    }
  };

  return (
    <>
    {receipt}
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`${t.stock.stockIn} · ${productLabel(product)}`}
      description={`Currently ${formatQty(stockDisplay(product.stockBase, choice))} ${choice.unitSymbol} on hand.`}
      size="md"
    >
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="stock-unit">Unit</Label>
            <Select id="stock-unit" {...register('unitId')}>
              {product.choices.map((entry) => (
                <option key={entry.unitId} value={entry.unitId}>
                  {entry.unitName} ({entry.unitSymbol})
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="stock-qty">Quantity</Label>
            <Input id="stock-qty" type="number" min={0.001} step="any" {...register('qty')} />
            {errors.qty && <p className="mt-1 text-xs text-berry">{errors.qty.message}</p>}
            {choice.unitId !== primary?.unitId && choice.factor > 1 && (
              <p className="mt-1 text-[10px] text-muted">
                = {formatBaseQty((Number(qty) || 0) * choice.factor, product)} into stock
              </p>
            )}
          </div>
        </div>
        <div>
          <Label htmlFor="cost-unit">Cost per {choice.unitSymbol}</Label>
          <Input id="cost-unit" type="number" min={0} step={1} {...register('costPerUnit')} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="supplier">Supplier</Label>
            <Select id="supplier" {...register('supplierId')}>
              <option value="">None</option>
              {(suppliers ?? []).map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="ref">Reference</Label>
            <Input id="ref" placeholder="Invoice / note" {...register('reference')} />
          </div>
        </div>
        <div className="rounded-2xl bg-cream px-4 py-3">
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted">Total cost</span>
            <span className="numeric font-display text-xl font-semibold text-ink">
              {formatTZS(total)}
            </span>
          </div>
        </div>
        <PaymentFields value={payment} onChange={setPayment} total={total} idPrefix="stock-payment" />
        {error && (
          <div className="rounded-xl border border-[#f0cdd5] bg-[#fbecef] px-3 py-2 text-xs font-medium text-berry">
            {error}
          </div>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Receive stock
          </Button>
        </div>
      </form>
    </Dialog>
    </>
  );
}

const adjustSchema = z.object({
  reason: z.enum(['damaged', 'expired', 'count_correction', 'other']),
  unitId: z.string().min(1),
  qty: z.coerce.number().min(0, 'Enter a quantity'),
  note: z.string().optional()
});

type AdjustForm = z.infer<typeof adjustSchema>;

export function AdjustStockDialog({
  product,
  open,
  onOpenChange
}: {
  product: CatalogProduct | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const user = useAuthStore((state) => state.user);
  const device = useAuthStore((state) => state.device);
  const [error, setError] = useState<string | null>(null);
  const primary = product ? defaultChoice(product.choices) : null;

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting }
  } = useForm<AdjustForm>({
    resolver: zodResolver(adjustSchema),
    defaultValues: { reason: 'damaged', unitId: primary?.unitId ?? '', qty: 0 }
  });

  const unitId = watch('unitId');
  const qty = watch('qty');
  const reason = watch('reason');
  const choice = product?.choices.find((entry) => entry.unitId === unitId) ?? primary;

  useEffect(() => {
    if (!open || !primary) return;
    reset({ reason: 'damaged', unitId: primary.unitId, qty: 0, note: '' });
    setError(null);
    // Once per opening, like stock in above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, product?.id, reset]);

  if (!product || !choice) return null;

  const baseDelta =
    reason === 'count_correction'
      ? Math.round((Number(qty) || 0) * choice.factor) - product.stockBase
      : -Math.round((Number(qty) || 0) * choice.factor);
  const blockedIncrease = baseDelta > 0;
  const newStock = product.stockBase + baseDelta;

  const onSubmit = async (values: AdjustForm) => {
    if (!user) return;
    if (baseDelta > 0) {
      setError("To add new stock, use 'Record Stock Purchase' on the Purchases page.");
      return;
    }
    if (baseDelta === 0) {
      setError('Enter a quantity that changes the stock.');
      return;
    }
    setError(null);
    try {
      await recordAdjustment({
        productId: product.id,
        qtyBase: baseDelta,
        reason: values.reason,
        note: values.note || null,
        user,
        device
      });
      toast.success('Stock adjusted', `${product.name} is now ${formatQty(stockDisplay(newStock, choice))} ${choice.unitSymbol}`);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof LocalRuleError ? err.message : 'Could not adjust stock');
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Adjust · ${product.name}`}
      description="Use this only to correct stock (damaged, expired or count). To add stock, use Record Stock Purchase."
      size="md"
    >
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-3">
        <div>
          <Label htmlFor="reason">Reason</Label>
          <Select id="reason" {...register('reason')}>
            <option value="damaged">Damaged</option>
            <option value="expired">Expired</option>
            <option value="count_correction">Count correction</option>
            <option value="other">Other</option>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="adjust-unit">Unit</Label>
            <Select id="adjust-unit" {...register('unitId')}>
              {product.choices.map((entry) => (
                <option key={entry.unitId} value={entry.unitId}>
                  {entry.unitName} ({entry.unitSymbol})
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="adjust-qty">
              {reason === 'count_correction' ? 'New counted quantity' : 'Quantity'}
            </Label>
            <Input id="adjust-qty" type="number" min={0} step="any" {...register('qty')} />
            {errors.qty && <p className="mt-1 text-xs text-berry">{errors.qty.message}</p>}
          </div>
        </div>
        {blockedIncrease && (
          <div className="rounded-xl border border-[#f2dfb5] bg-[#fdf3dd] px-3 py-2 text-xs font-medium text-[#8b681f]">
            To add new stock, use 'Record Stock Purchase' on the Purchases page.
          </div>
        )}
        <div>
          <Label htmlFor="adjust-note">Note (optional)</Label>
          <Input id="adjust-note" placeholder="What happened?" {...register('note')} />
        </div>
        <div className="grid grid-cols-2 gap-2 rounded-2xl bg-cream p-3">
          <div>
            <p className="text-[10px] uppercase tracking-wide text-muted">Current</p>
            <p className="numeric text-sm font-semibold text-ink">
              {formatQty(stockDisplay(product.stockBase, choice))} {choice.unitSymbol}
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide text-muted">After adjustment</p>
            <p className={`numeric text-sm font-semibold ${newStock < 0 ? 'text-berry' : 'text-moss'}`}>
              {formatQty(stockDisplay(newStock, choice))} {choice.unitSymbol}
            </p>
          </div>
        </div>
        {error && (
          <div className="rounded-xl border border-[#f0cdd5] bg-[#fbecef] px-3 py-2 text-xs font-medium text-berry">
            {error}
          </div>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting || baseDelta >= 0}>
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Save adjustment
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
