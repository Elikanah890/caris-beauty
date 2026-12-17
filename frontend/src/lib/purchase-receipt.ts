import type { jsPDF } from 'jspdf';
import { db, getActiveBusiness } from './db';
import { formatBaseQty, packagingLabel, productLabel } from './packaging';
import { defaultChoice, unitChoices } from './pricing';
import { PAYMENT_METHOD_LABEL, purchaseMoney, type PurchaseMoney } from './purchases';
import { eatDateKey, formatCost, formatDateTime, formatQty, formatTZS } from './format';
import type {
  Business,
  Product,
  ProductUnit,
  Purchase,
  PurchaseItem,
  PurchaseReturn,
  Supplier,
  Unit
} from './types';

export interface ReceiptLine {
  item: PurchaseItem;
  name: string;
  /** "2 bag" */
  quantity: string;
  /** "100 kg"; null when it says the same as `quantity`. */
  stockQuantity: string | null;
  /** "1 bag = 50 kg"; null for goods bought in their own stock unit. */
  packaging: string | null;
  /** "TZS 120,000 / bag" */
  buyingPrice: string;
  goodsTotal: number;
  /** Cost per pack after transport, other costs and discount. */
  actualPerPack: string;
  /** The same cost per kg / L / piece; null when it equals `actualPerPack`. */
  actualPerStockUnit: string | null;
  actualTotal: number;
}

export interface PurchaseReceipt {
  purchase: Purchase;
  business: Business | null;
  invoiceNo: string;
  supplierName: string;
  supplierContact: string | null;
  recordedBy: string;
  purchasedAt: string;
  lines: ReceiptLine[];
  money: PurchaseMoney;
  paymentMethod: string | null;
}

export function buildPurchaseReceipt(input: {
  purchase: Purchase;
  items: PurchaseItem[];
  returns?: PurchaseReturn[];
  supplier?: Supplier | null;
  recordedBy?: string | null;
  business?: Business | null;
  products: Product[];
  productUnits: ProductUnit[];
  units: Unit[];
}): PurchaseReceipt {
  const { purchase, supplier } = input;
  const unitById = new Map(input.units.map((unit) => [unit.id, unit]));

  const lines = input.items.map((item): ReceiptLine => {
    const product = input.products.find((entry) => entry.id === item.productId);
    const qty = Number(item.qty);
    const qtyBase = Number(item.qtyBase);
    const goodsTotal = Number(item.lineTotal);
    const actualTotal = Number(item.actualLineTotal ?? item.lineTotal);
    const line: ReceiptLine = {
      item,
      name: productLabel({ name: item.productName, variant: product?.variant }),
      quantity: `${formatQty(qty)} ${item.unitSymbol}`,
      stockQuantity: null,
      packaging: null,
      buyingPrice: `${formatTZS(goodsTotal / qty)} / ${item.unitSymbol}`,
      goodsTotal,
      actualPerPack: `${formatCost(actualTotal / qty)} / ${item.unitSymbol}`,
      actualPerStockUnit: null,
      actualTotal
    };
    if (!product) return line;

    const base = unitById.get(product.baseUnitId);
    const packaged = {
      baseUnitName: base?.name,
      baseUnitSymbol: base?.symbol,
      choices: unitChoices(
        product,
        input.productUnits.filter((unit) => unit.productId === product.id),
        input.units
      )
    };
    const stockUnit = defaultChoice(packaged.choices);
    if (item.unitId === stockUnit.unitId) return line;
    line.stockQuantity = formatBaseQty(qtyBase, packaged);
    line.actualPerStockUnit = `${formatCost((actualTotal / qtyBase) * stockUnit.factor)} / ${stockUnit.unitSymbol}`;
    if (Number(item.factor) > 1) {
      // The factor saved with the purchase, in case packaging was edited since.
      line.packaging = packagingLabel(
        { ...stockUnit, unitSymbol: item.unitSymbol, factor: Number(item.factor) },
        packaged
      );
    }
    return line;
  });

  const returned = (input.returns ?? []).reduce((sum, row) => sum + Number(row.creditAmount ?? 0), 0);
  const money = purchaseMoney(purchase, returned);
  return {
    purchase,
    business: input.business ?? null,
    invoiceNo: purchase.reference?.trim() || `PUR-${purchase.id.slice(0, 8).toUpperCase()}`,
    supplierName: supplier?.name ?? purchase.supplierName ?? 'No supplier',
    supplierContact: [supplier?.phone, supplier?.address].filter(Boolean).join(' · ') || null,
    recordedBy: input.recordedBy ?? purchase.createdByName ?? '—',
    purchasedAt: purchase.purchasedAt,
    lines,
    money,
    paymentMethod: money.paid > 0 ? PAYMENT_METHOD_LABEL[purchase.paidVia ?? ''] ?? null : null
  };
}

/** Everything comes from this device's database, so receipts work offline. */
export async function loadPurchaseReceipt(purchaseId: string): Promise<PurchaseReceipt | null> {
  const purchase = await db.purchases.get(purchaseId);
  if (!purchase) return null;
  const items = await db.purchase_items.where('purchaseId').equals(purchaseId).sortBy('createdAt');
  const productIds = items.map((item) => item.productId).filter((id): id is string => Boolean(id));
  const [returns, supplier, recorder, business, products, productUnits, units] = await Promise.all([
    db.purchase_returns.where('purchaseId').equals(purchaseId).toArray(),
    purchase.supplierId ? db.suppliers.get(purchase.supplierId) : undefined,
    purchase.createdBy ? db.users.get(purchase.createdBy) : undefined,
    getActiveBusiness(),
    db.products.where('id').anyOf(productIds).toArray(),
    db.product_units.where('productId').anyOf(productIds).toArray(),
    db.units.toArray()
  ]);
  return buildPurchaseReceipt({
    purchase,
    items,
    returns,
    supplier,
    recordedBy: recorder?.name,
    business,
    products,
    productUnits,
    units
  });
}

/** Summary rows shared by the on-screen receipt and the PDF. */
export function receiptTotals(receipt: PurchaseReceipt): Array<{
  label: string;
  value: string;
  strong?: boolean;
}> {
  const { money, paymentMethod } = receipt;
  const rows: Array<{ label: string; value: string; strong?: boolean }> = [
    { label: 'Subtotal (goods)', value: formatTZS(money.goods) },
    { label: 'Transport', value: formatTZS(money.transport) }
  ];
  if (money.loading > 0) rows.push({ label: 'Loading', value: formatTZS(money.loading) });
  rows.push(
    { label: 'Other expenses', value: formatTZS(money.other) },
    { label: 'Discount', value: money.discount > 0 ? `-${formatTZS(money.discount)}` : formatTZS(0) },
    { label: 'Grand total', value: formatTZS(money.total), strong: true }
  );
  if (money.returned > 0) {
    rows.push({ label: 'Returned to supplier', value: `-${formatTZS(money.returned)}` });
  }
  if (money.paymentRecorded) {
    rows.push(
      { label: paymentMethod ? `Amount paid (${paymentMethod})` : 'Amount paid', value: formatTZS(money.paid) },
      { label: 'Outstanding balance', value: formatTZS(money.outstanding), strong: true }
    );
  } else {
    rows.push({ label: 'Payment', value: 'Not recorded' });
  }
  return rows;
}

export function receiptFileName(receipt: PurchaseReceipt): string {
  const invoice = receipt.invoiceNo.replace(/[^a-zA-Z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return `purchase-${invoice || 'receipt'}-${eatDateKey(receipt.purchasedAt)}.pdf`;
}

export async function purchaseReceiptPdf(receipt: PurchaseReceipt): Promise<jsPDF> {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const margin = 14;
  const right = doc.internal.pageSize.getWidth() - margin;
  const muted = () => doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(107, 98, 88);
  const ink = (size: number) => doc.setFont('helvetica', 'bold').setFontSize(size).setTextColor(31, 26, 20);
  const { business } = receipt;

  ink(16).text(business?.name ?? 'Business', margin, 18);
  muted();
  const contact = [business?.phone, business?.address, business?.tin ? `TIN ${business.tin}` : null]
    .filter(Boolean)
    .join(' · ');
  if (contact) doc.text(contact, margin, 23.5);
  ink(13).text('PURCHASE RECEIPT', right, 18, { align: 'right' });
  if (receipt.purchase.status === 'voided') {
    doc.setFontSize(11).setTextColor(180, 40, 60).text('VOIDED', right, 24, { align: 'right' });
  }
  doc.setDrawColor(226, 218, 206).line(margin, 27, right, 27);

  const details: Array<[string, string]> = [
    ['Supplier', receipt.supplierName],
    ['Invoice number', receipt.invoiceNo],
    ['Purchase date', formatDateTime(receipt.purchasedAt)],
    ['Recorded by', receipt.recordedBy]
  ];
  const columnWidth = (right - margin) / details.length;
  let detailsBottom = 38;
  details.forEach(([label, value], index) => {
    const x = margin + index * columnWidth;
    muted().text(label, x, 33);
    const wrapped = doc.splitTextToSize(value, columnWidth - 4) as string[];
    ink(10).text(wrapped, x, 38);
    detailsBottom = Math.max(detailsBottom, 38 + (wrapped.length - 1) * 4.2);
  });
  if (receipt.supplierContact) {
    detailsBottom += 4.5;
    muted().text(receipt.supplierContact, margin, detailsBottom);
  }

  const joinLines = (...parts: Array<string | null>) => parts.filter(Boolean).join('\n');
  const noCurrency = (value: string) => value.replace(/TZS /g, '');
  autoTable(doc, {
    startY: detailsBottom + 6,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 2, lineColor: [226, 218, 206], textColor: [31, 26, 20] },
    headStyles: { fillColor: [247, 242, 234], textColor: [107, 98, 88], fontSize: 8 },
    columnStyles: {
      0: { cellWidth: 8 },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' }
    },
    head: [
      ['#', 'Product', 'Quantity', 'Buying price', 'Amount', 'Actual cost per unit', 'Actual total'].map(
        (content, index) => ({ content, styles: { halign: index > 1 ? ('right' as const) : ('left' as const) } })
      )
    ],
    body: receipt.lines.map((line, index) => [
      String(index + 1),
      joinLines(line.name, line.packaging),
      joinLines(line.quantity, line.stockQuantity),
      noCurrency(line.buyingPrice),
      noCurrency(formatTZS(line.goodsTotal)),
      noCurrency(joinLines(line.actualPerPack, line.actualPerStockUnit)),
      noCurrency(formatTZS(line.actualTotal))
    ])
  });

  const totals = receiptTotals(receipt);
  const pageHeight = doc.internal.pageSize.getHeight();
  let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  if (y + totals.length * 6 + 24 > pageHeight) {
    doc.addPage();
    y = 20;
  }
  const labelX = right - 82;
  for (const row of totals) {
    if (row.strong) ink(10.5);
    else muted();
    doc.text(row.label, labelX, y).text(row.value, right, y, { align: 'right' });
    y += 6;
  }

  if (receipt.purchase.notes) {
    const notes = doc.splitTextToSize(`Notes: ${receipt.purchase.notes}`, right - margin) as string[];
    muted().text(notes, margin, y + 2);
    y += 2 + notes.length * 4.2;
  }
  muted().setFontSize(8).text(
    'All amounts are in Tanzanian shillings (TZS). Actual cost includes transport and other expenses, less discount.',
    margin,
    y + 6
  );

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    muted().setFontSize(8).text(`${receipt.invoiceNo} · Page ${page} of ${pages}`, right, pageHeight - 8, { align: 'right' });
  }
  return doc;
}
