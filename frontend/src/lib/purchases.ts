import type { Purchase, PurchaseItem, PurchaseReturn } from './types';

export const PAYMENT_METHOD_LABEL: Record<string, string> = {
  cash: 'Cash',
  mpesa: 'M-Pesa',
  tigopesa: 'Tigo Pesa',
  airtel: 'Airtel Money',
  bank: 'Bank'
};

export interface PurchaseMoney {
  goods: number;
  transport: number;
  loading: number;
  other: number;
  extra: number;
  discount: number;
  /** Goods + extra costs − discount. */
  total: number;
  /** Value of goods sent back to the supplier. */
  returned: number;
  paid: number;
  outstanding: number;
  /** False for older purchases and stock-ins saved before payments were recorded. */
  paymentRecorded: boolean;
}

export function purchaseMoney(purchase: Purchase, returned = 0): PurchaseMoney {
  const goods = Number(purchase.totalCost ?? 0);
  const transport = Number(purchase.transportCost ?? 0);
  const loading = Number(purchase.loadingCost ?? 0);
  const other = Number(purchase.otherCost ?? 0);
  const extra = Number(purchase.extraCostTotal ?? transport + loading + other);
  const discount = Number(purchase.discount ?? 0);
  const total = Math.max(0, goods + extra - discount);
  const paid = Number(purchase.amountPaid ?? 0);
  const paymentRecorded = Boolean(purchase.paidVia);
  const outstanding =
    paymentRecorded && purchase.status === 'received' ? Math.max(0, total - returned - paid) : 0;
  return { goods, transport, loading, other, extra, discount, total, returned, paid, outstanding, paymentRecorded };
}

/** Supplier credit for returned goods, per purchase. */
export function returnsByPurchase(returns: PurchaseReturn[] | undefined): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of returns ?? []) {
    map.set(row.purchaseId, (map.get(row.purchaseId) ?? 0) + Number(row.creditAmount ?? 0));
  }
  return map;
}

export interface BuyingCostRow {
  item: PurchaseItem;
  purchase: Purchase;
  /** Landed cost per stock unit (kg, L or piece). */
  unitCost: number;
  /** Percent change against the purchase before it; null for the first one and for voided ones. */
  change: number | null;
}

/** A product's purchases, newest first, with how its buying cost moved. */
export function buyingCostHistory(
  items: PurchaseItem[],
  purchases: Purchase[],
  stockUnitFactor: number
): BuyingCostRow[] {
  const byId = new Map(purchases.map((purchase) => [purchase.id, purchase]));
  let previous: number | null = null;
  return items
    .flatMap((item) => {
      const purchase = byId.get(item.purchaseId);
      return purchase ? [{ item, purchase }] : [];
    })
    .sort(
      (a, b) =>
        a.purchase.purchasedAt.localeCompare(b.purchase.purchasedAt) ||
        (a.item.createdAt ?? '').localeCompare(b.item.createdAt ?? '')
    )
    .map(({ item, purchase }) => {
      const qtyBase = Number(item.qtyBase);
      const landed = Number(item.actualLineTotal ?? item.lineTotal);
      const unitCost = qtyBase > 0 ? (landed / qtyBase) * stockUnitFactor : 0;
      if (purchase.status === 'voided') return { item, purchase, unitCost, change: null };
      const change = previous ? Math.round(((unitCost - previous) / previous) * 1000) / 10 : null;
      previous = unitCost;
      return { item, purchase, unitCost, change };
    })
    .reverse();
}
