'use client';

import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  ChevronRight,
  ListChecks,
  Loader2,
  PackagePlus,
  Plus,
  ShoppingBag,
  Trash2,
  Truck
} from 'lucide-react';
import { PageHeader, EmptyState } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { PermissionGate } from '@/components/permission-gate';
import { toast } from '@/components/ui/toast';
import { useCatalog, type CatalogProduct } from '@/lib/hooks';
import { useAuthStore } from '@/store/auth-store';
import { ProductPicker } from '@/components/purchases/product-picker';
import {
  FULLY_PAID_CASH,
  PaymentFields,
  resolvePayment,
  type PaymentDraft
} from '@/components/purchases/payment-fields';
import {
  PurchaseReceiptDialog,
  PurchaseReceiptView,
  usePurchaseReceipt
} from '@/components/purchases/purchase-receipt';
import { formatBaseQty, packagingLabel, productLabel } from '@/lib/packaging';
import { purchaseMoney, returnsByPurchase } from '@/lib/purchases';
import { recordPurchase, LocalRuleError } from '@/lib/repo';
import { db } from '@/lib/db';
import { apiRequest } from '@/lib/api';
import { pullAll } from '@/lib/sync';
import { allocateLandedCosts, defaultChoice, roundTZS, toQtyBase } from '@/lib/pricing';
import { eatDateKey, formatCost, formatDate, formatTZS } from '@/lib/format';
import { t } from '@/lib/strings';
import { uuid } from '@/lib/utils';
import type { PurchaseItem, Supplier } from '@/lib/types';

interface DraftRow {
  key: string;
  productId: string;
  unitId: string;
  qty: string;
  costPerUnit: string;
}

const emptyRow = (): DraftRow => ({ key: uuid(), productId: '', unitId: '', qty: '1', costPerUnit: '' });

/** A row for a product, in the unit it is normally counted in, at its current cost. */
const rowFor = (product: CatalogProduct): DraftRow => {
  const choice = defaultChoice(product.choices);
  const cost = Math.round(Number(product.costPerBase) * choice.factor);
  return {
    key: uuid(),
    productId: product.id,
    unitId: choice.unitId,
    qty: '1',
    costPerUnit: cost > 0 ? String(cost) : ''
  };
};

const PAGE_SIZE = 50;

const headerSchema = z.object({
  supplierId: z.string().optional(),
  reference: z.string().optional(),
  notes: z.string().optional(),
  discount: z.string().optional(),
  transportCost: z.string().optional(),
  loadingCost: z.string().optional(),
  otherCost: z.string().optional()
});

type HeaderForm = z.infer<typeof headerSchema>;

function PurchasesContent() {
  const catalog = useCatalog();
  const user = useAuthStore((state) => state.user);
  const device = useAuthStore((state) => state.device);
  const data = useLiveQuery(async () => {
    const [rows, items, returns, users] = await Promise.all([
      db.purchases.orderBy('purchasedAt').reverse().toArray(),
      db.purchase_items.toArray(),
      db.purchase_returns.toArray(),
      db.users.toArray()
    ]);
    const itemCount = new Map<string, number>();
    for (const item of items) itemCount.set(item.purchaseId, (itemCount.get(item.purchaseId) ?? 0) + 1);
    const returned = returnsByPurchase(returns);
    const userName = new Map(users.map((entry) => [entry.id, entry.name]));
    return rows
      .filter((row) => itemCount.has(row.id))
      .map((row) => ({
        ...row,
        itemCount: itemCount.get(row.id)!,
        recordedBy: row.createdByName ?? userName.get(row.createdBy ?? '') ?? '—',
        money: purchaseMoney(row, returned.get(row.id) ?? 0)
      }));
  }, []);
  const suppliers = useLiveQuery(() => db.suppliers.filter((s) => !s.deletedAt).toArray(), []);
  const [open, setOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const detail = usePurchaseReceipt(detailId);
  const [supplierFilter, setSupplierFilter] = useState('');
  const [shown, setShown] = useState(PAGE_SIZE);
  const [payment, setPayment] = useState<PaymentDraft>(FULLY_PAID_CASH);
  const [rows, setRows] = useState<DraftRow[]>([emptyRow()]);
  const [error, setError] = useState<string | null>(null);
  const [supplierOpen, setSupplierOpen] = useState(false);
  const [supplierName, setSupplierName] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierError, setSupplierError] = useState<string | null>(null);
  const [savingSupplier, setSavingSupplier] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [returnItem, setReturnItem] = useState<PurchaseItem | null>(null);
  const [returnQty, setReturnQty] = useState('1');
  const [returnFactor, setReturnFactor] = useState(1);
  const [returnReason, setReturnReason] = useState('');
  const [returning, setReturning] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { isSubmitting }
  } = useForm<HeaderForm>({
    resolver: zodResolver(headerSchema),
    defaultValues: {
      supplierId: '',
      reference: '',
      notes: '',
      discount: '',
      transportCost: '',
      loadingCost: '',
      otherCost: ''
    }
  });

  const draftExtraCost = roundTZS(
    (Number(watch('transportCost')) || 0) +
      (Number(watch('loadingCost')) || 0) +
      (Number(watch('otherCost')) || 0)
  );
  const draftDiscount = roundTZS(Number(watch('discount')) || 0);

  const monthKey = eatDateKey().slice(0, 7);
  const received = (data ?? []).filter((purchase) => purchase.status === 'received');
  const monthSpend = received
    .filter((purchase) => eatDateKey(purchase.purchasedAt).startsWith(monthKey))
    .reduce((sum, purchase) => sum + purchase.money.total - purchase.money.returned, 0);
  const totalOwed = received.reduce((sum, purchase) => sum + purchase.money.outstanding, 0);
  const supplierNameById = new Map((suppliers ?? []).map((supplier) => [supplier.id, supplier.name]));
  const filtered = (data ?? []).filter(
    (purchase) => !supplierFilter || purchase.supplierId === supplierFilter
  );

  const productById = useMemo(
    () => new Map((catalog?.products ?? []).map((product) => [product.id, product])),
    [catalog?.products]
  );
  const lineTotals = rows.map((row) =>
    roundTZS((Number(row.qty) || 0) * (Number(row.costPerUnit) || 0))
  );
  const draftTotal = lineTotals.reduce((sum, line) => sum + line, 0);
  const grandTotal = Math.max(0, draftTotal + draftExtraCost - draftDiscount);
  const landed = allocateLandedCosts(lineTotals, draftExtraCost, draftDiscount);

  /** What a row puts into stock and what it really costs, for the line under it. */
  const rowSummary = (row: DraftRow, index: number): string | null => {
    const product = productById.get(row.productId);
    const choice = product?.choices.find((entry) => entry.unitId === row.unitId);
    if (!product || !choice) return null;
    const qtyBase = toQtyBase(Number(row.qty) || 0, choice.factor);
    if (qtyBase <= 0) return null;
    const stockUnit = defaultChoice(product.choices);
    const cost = formatCost((landed[index]!.actualLineTotal / qtyBase) * stockUnit.factor);
    return [
      choice.factor > stockUnit.factor ? packagingLabel(choice, product) : null,
      `adds ${formatBaseQty(qtyBase, product)}`,
      lineTotals[index]! > 0 ? `actual cost ${cost} / ${stockUnit.unitSymbol}` : null
    ]
      .filter(Boolean)
      .join(' · ');
  };

  const updateRow = (key: string, patch: Partial<DraftRow>) => {
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row))
    );
  };

  const onProductChange = (key: string, productId: string) => {
    const product = productById.get(productId);
    const { unitId, costPerUnit } = product ? rowFor(product) : emptyRow();
    updateRow(key, { productId, unitId, costPerUnit });
  };

  const addProducts = (products: CatalogProduct[]) =>
    setRows((current) => [...current.filter((row) => row.productId), ...products.map(rowFor)]);

  const onUnitChange = (key: string, unitId: string) => {
    const row = rows.find((entry) => entry.key === key);
    const product = productById.get(row?.productId ?? '');
    const choice = product?.choices.find((entry) => entry.unitId === unitId);
    updateRow(key, {
      unitId,
      ...(product && choice
        ? { costPerUnit: String(Math.round(Number(product.costPerBase) * choice.factor)) }
        : {})
    });
  };

  const addSupplier = async () => {
    const name = supplierName.trim();
    if (name.length < 2) {
      setSupplierError('Enter at least 2 characters');
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setSupplierError('Adding suppliers needs internet');
      return;
    }
    setSavingSupplier(true);
    setSupplierError(null);
    try {
      const res = await apiRequest<{ supplier: Supplier }>('/suppliers', {
        method: 'POST',
        body: { name, phone: supplierPhone.trim() || null }
      });
      await db.suppliers.put({
        ...res.supplier,
        updatedAt: new Date().toISOString()
      });
      setValue('supplierId', res.supplier.id, {
        shouldDirty: true,
        shouldValidate: true
      });
      toast.success('Supplier added', res.supplier.name);
      setSupplierName('');
      setSupplierPhone('');
      setSupplierOpen(false);
    } catch (err) {
      setSupplierError(err instanceof Error ? err.message : 'Could not add supplier');
    } finally {
      setSavingSupplier(false);
    }
  };

  const submit = async (header: HeaderForm) => {
    if (!user) return;
    setError(null);
    if (!header.supplierId) {
      setError('Select a supplier');
      return;
    }
    const selected = rows.filter((row) => row.productId);
    if (selected.length === 0) {
      setError('Add at least one product');
      return;
    }
    for (const row of selected) {
      const name = productLabel(productById.get(row.productId) ?? { name: 'this product' });
      if (!row.unitId) return setError(`Choose a unit for ${name}`);
      if (!(Number(row.qty) > 0)) return setError(`Enter the quantity of ${name}`);
      if (!row.costPerUnit.trim() || !(Number(row.costPerUnit) >= 0)) {
        return setError(`Enter the buying price of ${name}`);
      }
    }
    if (draftDiscount > draftTotal + draftExtraCost) {
      return setError('The discount is more than the purchase total');
    }
    const paid = resolvePayment(payment, grandTotal);
    if (paid.error) return setError(paid.error);
    const items = selected.map((row) => ({
      productId: row.productId,
      unitId: row.unitId,
      qty: Number(row.qty),
      costPerUnit: Number(row.costPerUnit) || 0
    }));
    try {
      const saved = await recordPurchase({
        supplierId: header.supplierId,
        reference: header.reference || null,
        notes: header.notes || null,
        discount: draftDiscount,
        transportCost: Number(header.transportCost) || 0,
        loadingCost: Number(header.loadingCost) || 0,
        otherCost: Number(header.otherCost) || 0,
        paidVia: paid.paidVia,
        amountPaid: paid.amountPaid,
        items,
        user,
        device
      });
      toast.success(
        'Purchase recorded — stock updated',
        `${items.length} item${items.length === 1 ? '' : 's'} added. Receipt ready.`
      );
      setReceiptId(saved.id);
      setOpen(false);
      reset({
        supplierId: '',
        reference: '',
        notes: '',
        discount: '',
        transportCost: '',
        loadingCost: '',
        otherCost: ''
      });
      setRows([emptyRow()]);
      setPayment(FULLY_PAID_CASH);
      setSupplierOpen(false);
      setSupplierName('');
      setSupplierPhone('');
      setSupplierError(null);
    } catch (err) {
      setError(err instanceof LocalRuleError ? err.message : 'Could not record purchase');
    }
  };

  const submitPurchaseReturn = async () => {
    if (!detail || !returnItem) return;
    const qty = toQtyBase(Number(returnQty), returnFactor);
    if (!Number.isFinite(qty) || qty <= 0) {
      toast.error('Enter a valid return quantity');
      return;
    }
    setReturning(true);
    try {
      await apiRequest(`/purchases/${detail.purchase.id}/returns`, {
        method: 'POST',
        body: { purchaseItemId: returnItem.id, qtyBase: qty, reason: returnReason.trim() || null }
      });
      await pullAll();
      toast.success('Purchase return recorded', 'Stock, batch and cost updated.');
      setReturnItem(null);
      setReturnQty('1');
      setReturnReason('');
    } catch (err) {
      toast.error('Could not return item', err instanceof Error ? err.message : undefined);
    } finally {
      setReturning(false);
    }
  };

  const closeDetail = () => {
    setDetailId(null);
    setReturnItem(null);
  };

  const startReturn = (item: PurchaseItem) => {
    setReturnItem(item);
    setReturnQty('1');
    setReturnFactor(Number(item.factor) || 1);
    setReturnReason('');
  };
  // The pack it was bought in, then smaller units for returning part of a pack.
  const returnUnits = returnItem
    ? [
        { symbol: returnItem.unitSymbol, factor: Number(returnItem.factor) || 1 },
        ...(productById.get(returnItem.productId ?? '')?.choices ?? [])
          .filter((choice) => choice.factor < Number(returnItem.factor))
          .sort((a, b) => b.factor - a.factor)
          .map((choice) => ({ symbol: choice.unitSymbol, factor: choice.factor }))
      ]
    : [];

  const voidPurchase = async () => {
    if (!detail) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      toast.error('Voiding a purchase needs internet');
      return;
    }
    if (!window.confirm('Void this purchase? Stock and purchase batches will be reversed.')) return;
    setVoiding(true);
    try {
      await apiRequest(`/purchases/${detail.purchase.id}/void`, { method: 'POST' });
      await pullAll();
      toast.success('Purchase voided', 'Stock and batches were reversed.');
      closeDetail();
    } catch (err) {
      toast.error('Could not void purchase', err instanceof Error ? err.message : undefined);
    } finally {
      setVoiding(false);
    }
  };

  return (
    <div>
      <PageHeader
        eyebrow={t.purchases.title}
        title={t.purchases.title}
        subtitle={t.purchases.subtitle}
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => {
                setOpen(true);
                setPickerOpen(true);
              }}
            >
              <ListChecks size={15} /> Bulk purchase
            </Button>
            <Button onClick={() => setOpen(true)}>
              <Plus size={15} /> {t.purchases.add}
            </Button>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="p-4">
            <span className="inline-flex rounded-xl bg-brand-50 p-2.5 text-brand-600">
              <ShoppingBag size={17} />
            </span>
            <p className="mt-3 text-[10px] font-medium uppercase tracking-wide text-muted">
              {t.purchases.title}
            </p>
            <p className="numeric mt-0.5 font-display text-xl font-semibold text-ink">
              {data?.length ?? 0}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <span className="inline-flex rounded-xl bg-[#eef4ec] p-2.5 text-moss">
              <Truck size={17} />
            </span>
            <p className="mt-3 text-[10px] font-medium uppercase tracking-wide text-muted">
              This month
            </p>
            <p className="numeric mt-0.5 font-display text-xl font-semibold text-ink">
              {formatTZS(monthSpend)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <span className="inline-flex rounded-xl bg-[#fdf3dd] p-2.5 text-[#9a7020]">
              <PackagePlus size={17} />
            </span>
            <p className="mt-3 text-[10px] font-medium uppercase tracking-wide text-muted">
              Owed to suppliers
            </p>
            <p className={`numeric mt-0.5 font-display text-xl font-semibold ${totalOwed > 0 ? 'text-berry' : 'text-ink'}`}>
              {formatTZS(totalOwed)}
            </p>
          </CardContent>
        </Card>
      </div>

      {(data?.length ?? 0) > 0 && (
        <Select
          value={supplierFilter}
          aria-label="Filter by supplier"
          className="mt-4 sm:max-w-xs"
          onChange={(event) => {
            setSupplierFilter(event.target.value);
            setShown(PAGE_SIZE);
          }}
        >
          <option value="">All suppliers</option>
          {(suppliers ?? []).map((supplier) => (
            <option key={supplier.id} value={supplier.id}>
              {supplier.name}
            </option>
          ))}
        </Select>
      )}

      <div className="surface mt-3 overflow-hidden">
        {!data ? (
          <div className="h-40 animate-pulse bg-cream/50" />
        ) : data.length === 0 ? (
          <EmptyState
            title={t.purchases.empty}
            description="Record a supplier delivery to add stock and update your cost price."
            icon={<Truck size={22} />}
            action={<Button onClick={() => setOpen(true)}>Record purchase</Button>}
          />
        ) : filtered.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted">No purchases from this supplier yet.</p>
        ) : (
          <div className="divide-y divide-line/70">
            {filtered.slice(0, shown).map((purchase) => (
              <button
                key={purchase.id}
                type="button"
                onClick={() => setDetailId(purchase.id)}
                className="flex w-full items-center gap-3 p-3.5 text-left transition hover:bg-cream/40"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-cream text-brand-600">
                  <Truck size={17} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs font-semibold text-ink">
                      {supplierNameById.get(purchase.supplierId ?? '') ?? purchase.supplierName ?? 'No supplier'}
                    </p>
                    {purchase.reference && <Badge variant="default">{purchase.reference}</Badge>}
                    {purchase.status === 'voided' && <Badge variant="danger">Voided</Badge>}
                    {purchase.money.outstanding > 0 && (
                      <Badge variant="warning">Owe {formatTZS(purchase.money.outstanding)}</Badge>
                    )}
                  </div>
                  <p className="text-[10px] text-muted">
                    {formatDate(purchase.purchasedAt)} · {purchase.itemCount} item
                    {purchase.itemCount === 1 ? '' : 's'} · {purchase.recordedBy}
                  </p>
                </div>
                <p className="numeric text-sm font-bold text-ink">{formatTZS(purchase.money.total)}</p>
                <ChevronRight size={15} className="text-muted" />
              </button>
            ))}
            {filtered.length > shown && (
              <button
                type="button"
                onClick={() => setShown((count) => count + PAGE_SIZE)}
                className="w-full p-3 text-center text-xs font-semibold text-brand-700 hover:bg-cream/40"
              >
                Show more
              </button>
            )}
          </div>
        )}
      </div>

      <Dialog
        open={open}
        onOpenChange={(next) => !pickerOpen && setOpen(next)}
        title={t.purchases.add}
        description="Offline-friendly. Stock and cost prices update on this device now."
        size="xl"
      >
        <form onSubmit={handleSubmit(submit)} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="purchase-supplier">Supplier</Label>
              <div className="flex gap-2">
                <Select
                  id="purchase-supplier"
                  {...register('supplierId')}
                  className="flex-1"
                >
                  <option value="">Select supplier</option>
                  {(suppliers ?? []).map((supplier) => (
                    <option key={supplier.id} value={supplier.id}>
                      {supplier.name}
                    </option>
                  ))}
                </Select>
                {user?.role === 'owner' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSupplierOpen((value) => !value);
                      setSupplierError(null);
                    }}
                  >
                    <Plus size={13} /> Add
                  </Button>
                )}
              </div>
              {supplierOpen && user?.role === 'owner' && (
                <div className="mt-2 rounded-xl border border-line bg-cream/60 p-3">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      value={supplierName}
                      onChange={(event) => {
                        setSupplierName(event.target.value);
                        setSupplierError(null);
                      }}
                      placeholder="Supplier name"
                    />
                    <Input
                      value={supplierPhone}
                      onChange={(event) => setSupplierPhone(event.target.value)}
                      placeholder="Phone (optional)"
                      inputMode="tel"
                    />
                  </div>
                  {supplierError && (
                    <p className="mt-2 text-[11px] font-medium text-berry">
                      {supplierError}
                    </p>
                  )}
                  <div className="mt-2 flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void addSupplier()}
                      disabled={savingSupplier || supplierName.trim().length < 2}
                    >
                      {savingSupplier ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : null}
                      Save
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setSupplierOpen(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </div>
            <div>
              <Label htmlFor="purchase-ref">Invoice number</Label>
              <Input id="purchase-ref" placeholder="From the supplier's invoice" {...register('reference')} />
            </div>
          </div>

          <div className="rounded-2xl border border-line">
            <div className="flex items-center justify-between border-b border-line px-3 py-2">
              <p className="text-[11px] font-semibold text-ink">{t.purchases.items}</p>
              <div className="flex flex-wrap justify-end gap-1.5">
                <Button type="button" variant="soft" size="sm" onClick={() => setPickerOpen(true)}>
                  <ListChecks size={13} /> Add many products
                </Button>
                <Button
                  type="button"
                  variant="soft"
                  size="sm"
                  onClick={() => setRows((current) => [...current, emptyRow()])}
                >
                  <Plus size={13} /> Add item
                </Button>
              </div>
            </div>
            <div className="space-y-2 p-2.5">
              {rows.map((row, index) => {
                const product = productById.get(row.productId);
                const summary = rowSummary(row, index);
                return (
                  <div key={row.key} className="rounded-xl border border-line bg-white p-3">
                    <div className="flex items-end gap-2">
                      <div className="min-w-0 flex-1">
                        <Label className="mb-1 text-[9px]">Product</Label>
                        <Select
                          value={row.productId}
                          aria-label="Product"
                          onChange={(event) => onProductChange(row.key, event.target.value)}
                        >
                          <option value="">Choose product</option>
                          {(catalog?.products ?? []).map((entry) => (
                            <option key={entry.id} value={entry.id}>
                              {productLabel(entry)}
                              {entry.sku ? ` (${entry.sku})` : ''}
                            </option>
                          ))}
                        </Select>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setRows((current) => current.filter((entry) => entry.key !== row.key))
                        }
                        className="mb-0.5 flex h-9 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-[#fbecef] hover:text-berry"
                        aria-label="Remove item"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>

                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      <div>
                        <Label className="mb-1 text-[9px]">Qty</Label>
                        <Input
                          type="number"
                          min={0.001}
                          step="any"
                          aria-label="Quantity"
                          value={row.qty}
                          onChange={(event) => updateRow(row.key, { qty: event.target.value })}
                        />
                      </div>
                      <div>
                        <Label className="mb-1 text-[9px]">Unit</Label>
                        <Select
                          value={row.unitId}
                          aria-label="Unit"
                          onChange={(event) => onUnitChange(row.key, event.target.value)}
                          className="h-10 text-xs"
                        >
                          <option value="">Select unit</option>
                          {(product?.choices ?? []).map((choice) => (
                            <option key={choice.unitId} value={choice.unitId}>
                              {choice.unitName} ({choice.unitSymbol})
                            </option>
                          ))}
                        </Select>
                      </div>
                      <div className="col-span-2 sm:col-span-1">
                        <Label className="mb-1 text-[9px]">
                          Buying price
                          {product?.choices.find((choice) => choice.unitId === row.unitId)
                            ? ` / ${product.choices.find((choice) => choice.unitId === row.unitId)!.unitSymbol}`
                            : ''}
                        </Label>
                        <Input
                          type="number"
                          min={0}
                          step={1}
                          aria-label="Buying price"
                          value={row.costPerUnit}
                          onChange={(event) =>
                            updateRow(row.key, { costPerUnit: event.target.value })
                          }
                        />
                      </div>
                    </div>

                    <div className="mt-2 flex items-center justify-between rounded-lg bg-cream/70 px-3 py-1.5">
                      <span className="text-[10px] text-muted">Line total</span>
                      <span className="numeric text-sm font-semibold text-ink">
                        {formatTZS(lineTotals[index])}
                      </span>
                    </div>
                    {summary && <p className="mt-1.5 text-[10px] text-muted">{summary}</p>}
                  </div>
                );
              })}
            </div>
            <div className="space-y-1.5 border-t border-line px-3 py-2.5">
              <div className="flex items-center justify-between text-[11px] text-muted">
                <span>Goods cost</span>
                <span className="numeric font-semibold text-ink">{formatTZS(draftTotal)}</span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-muted">
                <span>Extra costs</span>
                <span className="numeric font-semibold text-ink">{formatTZS(draftExtraCost)}</span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-muted">
                <span>Discount</span>
                <span className="numeric font-semibold text-ink">
                  {draftDiscount > 0 ? '-' : ''}
                  {formatTZS(draftDiscount)}
                </span>
              </div>
              <div className="flex items-center justify-between border-t border-line/70 pt-1.5">
                <span className="text-[11px] font-semibold text-ink">Total landed cost</span>
                <span className="numeric font-display text-lg font-semibold text-ink">
                  {formatTZS(grandTotal)}
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-line p-3">
            <p className="text-[11px] font-semibold text-ink">Transport, other costs and discount</p>
            <p className="mt-0.5 text-[10px] text-muted">
              Shared across the products by value, so profit uses what each one really cost you.
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <Label htmlFor="purchase-transport" className="mb-1 text-[9px]">
                  Transport (usafiri)
                </Label>
                <Input id="purchase-transport" type="number" min={0} step={1} placeholder="0" {...register('transportCost')} />
              </div>
              <div>
                <Label htmlFor="purchase-loading" className="mb-1 text-[9px]">
                  Loading (kupakia)
                </Label>
                <Input id="purchase-loading" type="number" min={0} step={1} placeholder="0" {...register('loadingCost')} />
              </div>
              <div>
                <Label htmlFor="purchase-other" className="mb-1 text-[9px]">
                  Other costs
                </Label>
                <Input id="purchase-other" type="number" min={0} step={1} placeholder="0" {...register('otherCost')} />
              </div>
              <div>
                <Label htmlFor="purchase-discount" className="mb-1 text-[9px]">
                  Discount
                </Label>
                <Input id="purchase-discount" type="number" min={0} step={1} placeholder="0" {...register('discount')} />
              </div>
            </div>
          </div>

          <PaymentFields value={payment} onChange={setPayment} total={grandTotal} idPrefix="purchase-payment" />
          <div>
            <Label htmlFor="purchase-notes">Notes (optional)</Label>
            <Input id="purchase-notes" {...register('notes')} />
          </div>

          {error && (
            <div className="rounded-xl border border-[#f0cdd5] bg-[#fbecef] px-3 py-2 text-xs font-medium text-berry">
              {error}
            </div>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting || draftTotal <= 0}>
              {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackagePlus size={15} />}
              Record purchase
            </Button>
          </div>
        </form>
      </Dialog>

      <ProductPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        products={catalog?.products ?? []}
        categories={catalog?.categories ?? []}
        addedIds={rows.map((row) => row.productId).filter(Boolean)}
        onAdd={addProducts}
      />

      <PurchaseReceiptDialog purchaseId={receiptId} onClose={() => setReceiptId(null)} />

      <Dialog
        open={Boolean(detailId && detail)}
        onOpenChange={(next) => !next && closeDetail()}
        title={`Purchase · ${detail?.invoiceNo ?? ''}`}
        size="lg"
      >
        {detail && (
          <div>
            <PurchaseReceiptView receipt={detail} onReturnItem={startReturn} />
            {returnItem && detail.purchase.status === 'received' && (
              <div className="mt-3 rounded-xl border border-line p-3">
                <p className="text-xs font-semibold text-ink">
                  Return {returnItem.productName} to supplier
                </p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="purchase-return-qty" className="mb-1 text-[9px]">
                      Quantity
                    </Label>
                    <div className="flex gap-1.5">
                      <Input
                        id="purchase-return-qty"
                        type="number"
                        min={0}
                        step="any"
                        value={returnQty}
                        onChange={(event) => setReturnQty(event.target.value)}
                      />
                      <Select
                        aria-label="Return unit"
                        className="w-24 shrink-0"
                        value={returnFactor}
                        onChange={(event) => setReturnFactor(Number(event.target.value))}
                      >
                        {returnUnits.map((unit) => (
                          <option key={unit.symbol} value={unit.factor}>
                            {unit.symbol}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="purchase-return-reason" className="mb-1 text-[9px]">
                      Reason (optional)
                    </Label>
                    <Input
                      id="purchase-return-reason"
                      value={returnReason}
                      onChange={(event) => setReturnReason(event.target.value)}
                      placeholder="Damaged / wrong item"
                    />
                  </div>
                </div>
                <div className="mt-2 flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setReturnItem(null)}
                    disabled={returning}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void submitPurchaseReturn()}
                    disabled={returning}
                  >
                    {returning ? <Loader2 size={13} className="animate-spin" /> : null}
                    Record return
                  </Button>
                </div>
              </div>
            )}
            {detail.purchase.status === 'voided' && (
              <p className="mt-2 rounded-xl bg-[#fbecef] px-3 py-2 text-[11px] font-medium text-berry">
                This purchase was voided.
              </p>
            )}
            {detail.purchase.status !== 'voided' && (
              <div className="mt-3 flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void voidPurchase()}
                  disabled={voiding}
                  className="text-berry"
                >
                  {voiding ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  Void purchase
                </Button>
              </div>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}

export default function PurchasesPage() {
  return (
    <PermissionGate flag="stock.receive">
      <PurchasesContent />
    </PermissionGate>
  );
}
