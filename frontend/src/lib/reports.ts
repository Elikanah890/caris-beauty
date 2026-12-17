import type {
  Business,
  Category,
  Customer,
  Expense,
  Payment,
  Period,
  Product,
  ProductUnit,
  Purchase,
  PurchaseItem,
  PurchaseReturn,
  Sale,
  SaleItem,
  SaleReturn,
  StockMovement,
  Supplier,
  Unit,
  User
} from './types';
import { eatParts, fromEatParts } from './format';
import { defaultChoice, lineCost, roundTZS, unitChoices } from './pricing';
import { purchaseMoney, returnsByPurchase } from './purchases';

export interface ReportSnapshot {
  business?: Business;
  sales: Sale[];
  saleItems: SaleItem[];
  payments: Payment[];
  expenses: Expense[];
  products: Product[];
  movements: StockMovement[];
  users: User[];
  customers: Customer[];
  categories: Category[];
  purchases?: Purchase[];
  purchaseItems?: PurchaseItem[];
  saleReturns?: SaleReturn[];
  purchaseReturns?: PurchaseReturn[];
  suppliers?: Supplier[];
  units?: Unit[];
  productUnits?: ProductUnit[];
}

export interface DateRange {
  from: Date;
  to: Date;
}

export function periodRange(
  period: Period,
  from?: string | null,
  to?: string | null,
  now = new Date()
): DateRange {
  if (period === 'custom') {
    const start = from ? new Date(from) : new Date(0);
    const end = to ? new Date(to) : now;
    return { from: start, to: end };
  }
  const p = eatParts(now);
  const today = fromEatParts(p.year, p.month, p.day);
  const tomorrow = fromEatParts(p.year, p.month, p.day + 1);
  if (period === 'today') return { from: today, to: tomorrow };
  if (period === 'week') {
    const offset = (p.weekday + 6) % 7;
    return { from: fromEatParts(p.year, p.month, p.day - offset), to: tomorrow };
  }
  if (period === 'month') {
    return { from: fromEatParts(p.year, p.month, 1), to: tomorrow };
  }
  return { from: fromEatParts(p.year, 0, 1), to: tomorrow };
}

export function inRange(value: string | Date | null | undefined, range: DateRange): boolean {
  if (!value) return false;
  const time = (typeof value === 'string' ? new Date(value) : value).getTime();
  return time >= range.from.getTime() && time < range.to.getTime();
}

export function includedSaleIds(
  sales: Sale[],
  payments: Payment[],
  range: DateRange
): Set<string> {
  const ids = new Set<string>();
  for (const sale of sales) {
    if (sale.status !== 'completed') continue;
    if (!inRange(sale.soldAt, range)) continue;
    const hasLivePayment = payments.some(
      (payment) => payment.saleId === sale.id && !payment.isReversed
    );
    if (hasLivePayment) ids.add(sale.id);
  }
  return ids;
}

export function summary(snapshot: ReportSnapshot, range: DateRange) {
  const ids = includedSaleIds(snapshot.sales, snapshot.payments, range);
  const sales = snapshot.sales.filter((sale) => ids.has(sale.id));
  const revenue = sales.reduce((sum, sale) => sum + Number(sale.total), 0);
  const subtotal = sales.reduce((sum, sale) => sum + Number(sale.subtotal), 0);
  const discount = sales.reduce((sum, sale) => sum + Number(sale.discount), 0);

  const itemRows = snapshot.saleItems.filter((item) => ids.has(item.saleId));
  const cogs = itemRows.reduce(
    (sum, item) => sum + lineCost(item.qtyBase, item.costPerBase),
    0
  );

  const expenseRows = snapshot.expenses.filter(
    (expense) => !expense.deletedAt && inRange(expense.spentAt, range)
  );
  const expenses = expenseRows.reduce((sum, expense) => sum + Number(expense.amount), 0);

  const livePayments = snapshot.payments.filter(
    (payment) => ids.has(payment.saleId) && !payment.isReversed
  );
  const tenderBreakdown: Record<string, number> = {};
  for (const payment of livePayments) {
    tenderBreakdown[payment.tender] =
      (tenderBreakdown[payment.tender] ?? 0) + Number(payment.amount);
  }

  const inventoryLosses = snapshot.movements
    .filter(
      (movement) =>
        movement.movementType === 'adjustment' &&
        Number(movement.qtyBase) < 0 &&
        inRange(movement.createdAt, range)
    )
    .reduce(
      (sum, movement) =>
        sum + lineCost(Math.abs(Number(movement.qtyBase)), Number(movement.unitCost ?? 0)),
      0
    );

  const returnRows = (snapshot.saleReturns ?? []).filter((row) => inRange(row.createdAt, range));
  const returnsTotal = returnRows.reduce((sum, row) => sum + Number(row.refundAmount ?? 0), 0);
  const returnsCogsReversed = returnRows.reduce(
    (sum, row) =>
      sum + (row.restocked ? lineCost(row.qtyBase ?? 0, row.costPerBase ?? 0) : 0),
    0
  );
  const grossSales = revenue;
  const netSales = grossSales - returnsTotal;
  const netCogs = Math.max(0, cogs - returnsCogsReversed);
  const grossProfit = netSales - netCogs;
  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    sales: netSales,
    grossSales,
    returnsCount: returnRows.length,
    returnsTotal,
    returnsCogsReversed,
    subtotal,
    discount,
    cogs: netCogs,
    grossProfit,
    expenses,
    inventoryLosses,
    expenseCount: expenseRows.length,
    netProfit: grossProfit - expenses - inventoryLosses,
    saleCount: sales.length,
    averageSale: sales.length > 0 ? Math.round(revenue / sales.length) : 0,
    tenderBreakdown
  };
}

export interface ProfitLoss {
  subtotal: number;
  discount: number;
  grossSales: number;
  returnsTotal: number;
  revenue: number;
  cogs: number;
  grossProfit: number;
  expensesTotal: number;
  expensesByCategory: Record<string, number>;
  inventoryLosses: number;
  netProfit: number;
  profitMargin: number;
}

/**
 * Local-first Profit & Loss. Uses the same sale/COGS/expense definitions as
 * `summary` so the dashboard, reports cards and P&L table always agree.
 */
export function profitLoss(snapshot: ReportSnapshot, range: DateRange): ProfitLoss {
  const totals = summary(snapshot, range);
  const expenseRows = snapshot.expenses.filter(
    (expense) => !expense.deletedAt && inRange(expense.spentAt, range)
  );
  const expensesByCategory: Record<string, number> = {};
  for (const expense of expenseRows) {
    expensesByCategory[expense.category] =
      (expensesByCategory[expense.category] ?? 0) + Number(expense.amount);
  }

  return {
    subtotal: totals.subtotal,
    discount: totals.discount,
    grossSales: totals.grossSales,
    returnsTotal: totals.returnsTotal,
    revenue: totals.sales,
    cogs: totals.cogs,
    grossProfit: totals.grossProfit,
    expensesTotal: totals.expenses,
    expensesByCategory,
    inventoryLosses: totals.inventoryLosses,
    netProfit: totals.netProfit,
    profitMargin:
      totals.sales > 0 ? Math.round((totals.netProfit / totals.sales) * 100) : 0
  };
}

export function topProducts(
  snapshot: ReportSnapshot,
  range: DateRange,
  limit = 5,
  by: 'qty' | 'revenue' = 'qty'
) {
  const ids = includedSaleIds(snapshot.sales, snapshot.payments, range);
  const groups = new Map<
    string,
    { productId: string; productName: string; qtyBase: number; revenue: number; profit: number }
  >();

  for (const item of snapshot.saleItems) {
    if (!ids.has(item.saleId) || !item.productId) continue;
    const group = groups.get(item.productId) ?? {
      productId: item.productId,
      productName: item.productName,
      qtyBase: 0,
      revenue: 0,
      profit: 0
    };
    group.productName = item.productName;
    group.qtyBase += Number(item.qtyBase);
    group.revenue += Number(item.lineTotal);
    group.profit += Number(item.profit);
    groups.set(item.productId, group);
  }

  for (const row of snapshot.saleReturns ?? []) {
    if (!inRange(row.createdAt, range) || !row.productId) continue;
    const group = groups.get(row.productId);
    if (!group) continue;
    const cogsReversed = row.restocked ? lineCost(row.qtyBase ?? 0, row.costPerBase ?? 0) : 0;
    group.qtyBase -= Number(row.qtyBase ?? 0);
    group.revenue -= Number(row.refundAmount ?? 0);
    group.profit -= Number(row.refundAmount ?? 0) - cogsReversed;
  }

  return [...groups.values()]
    .filter((row) => row.qtyBase > 0 || row.revenue !== 0)
    .sort((a, b) => (by === 'qty' ? b.qtyBase - a.qtyBase : b.revenue - a.revenue))
    .slice(0, limit);
}

export function slowMovers(
  snapshot: ReportSnapshot,
  range: DateRange,
  threshold = 0
) {
  const ids = includedSaleIds(snapshot.sales, snapshot.payments, range);
  const sold = new Map<string, number>();
  for (const item of snapshot.saleItems) {
    if (!ids.has(item.saleId) || !item.productId) continue;
    sold.set(item.productId, (sold.get(item.productId) ?? 0) + Number(item.qtyBase));
  }

  const lastSold = new Map<string, string>();
  for (const sale of snapshot.sales) {
    if (sale.status !== 'completed') continue;
    for (const item of snapshot.saleItems) {
      if (item.saleId !== sale.id || !item.productId) continue;
      const current = lastSold.get(item.productId);
      if (!current || new Date(sale.soldAt) > new Date(current)) {
        lastSold.set(item.productId, sale.soldAt);
      }
    }
  }

  return snapshot.products
    .filter(
      (product) =>
        !product.deletedAt &&
        product.isActive &&
        (sold.get(product.id) ?? 0) <= threshold
    )
    .map((product) => ({
      productId: product.id,
      name: product.name,
      soldQty: sold.get(product.id) ?? 0,
      lastSoldAt: lastSold.get(product.id) ?? null,
      stockBase: stockFor(snapshot.movements, product.id)
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function stockFor(movements: StockMovement[], productId: string): number {
  return movements.reduce(
    (sum, movement) =>
      movement.productId === productId ? sum + Number(movement.qtyBase) : sum,
    0
  );
}

export function staffPerformance(snapshot: ReportSnapshot, range: DateRange) {
  const relevant = snapshot.sales.filter((sale) => inRange(sale.soldAt, range));
  const liveIds = includedSaleIds(snapshot.sales, snapshot.payments, range);

  return snapshot.users
    .filter((user) => !user.deletedAt)
    .map((user) => {
      const own = relevant.filter((sale) => sale.userId === user.id);
      const completed = own.filter((sale) => liveIds.has(sale.id));
      return {
        id: user.id,
        name: user.name,
        role: user.role,
        saleCount: completed.length,
        revenue: completed.reduce((sum, sale) => sum + Number(sale.total), 0),
        voidCount: own.filter((sale) => sale.status === 'voided').length,
        discount: completed.reduce((sum, sale) => sum + Number(sale.discount), 0)
      };
    })
    .sort((a, b) => b.revenue - a.revenue);
}

export function shrinkage(snapshot: ReportSnapshot, range: DateRange) {
  const groups = new Map<string, { reason: string; count: number; qtyBase: number; value: number }>();
  for (const movement of snapshot.movements) {
    if (movement.movementType !== 'adjustment' || !inRange(movement.createdAt, range)) continue;
    const reason = movement.reason ?? 'other';
    const group = groups.get(reason) ?? { reason, count: 0, qtyBase: 0, value: 0 };
    group.count += 1;
    group.qtyBase += Number(movement.qtyBase);
    group.value += lineCost(movement.qtyBase, movement.unitCost ?? 0);
    groups.set(reason, group);
  }
  return [...groups.values()];
}

export function closeDay(snapshot: ReportSnapshot, dateKey: string) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const from = fromEatParts(y ?? 1970, (m ?? 1) - 1, d ?? 1);
  const to = fromEatParts(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + 1);
  const range = { from, to };
  const totals = summary(snapshot, range);
  const top = topProducts(snapshot, range, 3, 'revenue');
  const voids = snapshot.sales.filter(
    (sale) => sale.status === 'voided' && inRange(sale.soldAt, range)
  ).length;
  const credit = totals.tenderBreakdown.credit ?? 0;
  return {
    date: dateKey,
    ...totals,
    cashExpected: totals.tenderBreakdown.cash ?? 0,
    creditGiven: credit,
    voidCount: voids,
    topProducts: top
  };
}

export function categoryBreakdown(snapshot: ReportSnapshot, range: DateRange) {
  const ids = includedSaleIds(snapshot.sales, snapshot.payments, range);
  const categories = new Map(snapshot.categories.map((c) => [c.id, c.name]));
  const productCategory = new Map(
    snapshot.products.map((p) => [p.id, p.categoryId ?? null])
  );
  const groups = new Map<string, { name: string; revenue: number; qty: number }>();

  for (const item of snapshot.saleItems) {
    if (!ids.has(item.saleId) || !item.productId) continue;
    const categoryId = productCategory.get(item.productId) ?? null;
    const name = (categoryId && categories.get(categoryId)) || 'Others';
    const group = groups.get(name) ?? { name, revenue: 0, qty: 0 };
    group.revenue += Number(item.lineTotal);
    group.qty += Number(item.qtyBase);
    groups.set(name, group);
  }

  return [...groups.values()].sort((a, b) => b.revenue - a.revenue);
}

export function trendSeries(snapshot: ReportSnapshot, period: Period, now = new Date()) {
  const range = periodRange(period, null, null, now);
  const ids = includedSaleIds(snapshot.sales, snapshot.payments, range);
  const sales = snapshot.sales.filter((sale) => ids.has(sale.id));

  if (period === 'today') {
    const buckets = Array.from({ length: 8 }, (_, index) => ({
      label: `${String(index * 3).padStart(2, '0')}:00`,
      revenue: 0,
      orders: 0
    }));
    for (const sale of sales) {
      const shifted = new Date(new Date(sale.soldAt).getTime() + 3 * 3600_000);
      const hour = shifted.getUTCHours();
      const index = Math.min(7, Math.floor(hour / 3));
      const bucket = buckets[index];
      if (bucket) {
        bucket.revenue += Number(sale.total);
        bucket.orders += 1;
      }
    }
    return buckets;
  }

  const days = period === 'week' ? 7 : period === 'month' ? 30 : 12;
  const buckets: Array<{ label: string; revenue: number; orders: number }> = [];
  const nowParts = eatParts(now);

  if (period === 'year') {
    for (let i = 0; i < 12; i += 1) {
      buckets.push({ label: String(i + 1).padStart(2, '0'), revenue: 0, orders: 0 });
    }
    for (const sale of sales) {
      const month = new Date(new Date(sale.soldAt).getTime() + 3 * 3600_000).getUTCMonth();
      const bucket = buckets[month];
      if (bucket) {
        bucket.revenue += Number(sale.total);
        bucket.orders += 1;
      }
    }
    return buckets;
  }

  for (let i = days - 1; i >= 0; i -= 1) {
    const date = fromEatParts(nowParts.year, nowParts.month, nowParts.day - i);
    const key = new Date(date.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
    buckets.push({ label: key, revenue: 0, orders: 0 });
  }
  const byKey = new Map(buckets.map((bucket) => [bucket.label, bucket]));
  for (const sale of sales) {
    const key = new Date(new Date(sale.soldAt).getTime() + 3 * 3600_000)
      .toISOString()
      .slice(0, 10);
    const bucket = byKey.get(key);
    if (bucket) {
      bucket.revenue += Number(sale.total);
      bucket.orders += 1;
    }
  }
  return buckets;
}


export function productProfit(snapshot: ReportSnapshot, range: DateRange) {
  const ids = includedSaleIds(snapshot.sales, snapshot.payments, range);
  const groups = new Map<
    string,
    {
      productId: string;
      productName: string;
      qtyBase: number;
      revenue: number;
      cogs: number;
      profit: number;
      saleCount: number;
    }
  >();
  const saleIdsByProduct = new Map<string, Set<string>>();

  for (const item of snapshot.saleItems) {
    if (!ids.has(item.saleId) || !item.productId) continue;
    const group = groups.get(item.productId) ?? {
      productId: item.productId,
      productName: item.productName,
      qtyBase: 0,
      revenue: 0,
      cogs: 0,
      profit: 0,
      saleCount: 0
    };
    group.productName = item.productName;
    group.qtyBase += Number(item.qtyBase);
    group.revenue += Number(item.lineTotal);
    group.cogs += lineCost(item.qtyBase, item.costPerBase);
    group.profit += Number(item.profit);
    const saleSet = saleIdsByProduct.get(item.productId) ?? new Set<string>();
    saleSet.add(item.saleId);
    saleIdsByProduct.set(item.productId, saleSet);
    group.saleCount = saleSet.size;
    groups.set(item.productId, group);
  }

  for (const row of snapshot.saleReturns ?? []) {
    if (!inRange(row.createdAt, range)) continue;
    const key = String(row.productId ?? `name:${row.productName ?? 'unknown'}`);
    const group = groups.get(key) ?? {
      productId: String(row.productId ?? 'return-only'),
      productName: String(row.productName ?? 'Unknown product'),
      qtyBase: 0,
      revenue: 0,
      cogs: 0,
      profit: 0,
      saleCount: 0
    };
    const cogsReversed = row.restocked ? lineCost(row.qtyBase ?? 0, row.costPerBase ?? 0) : 0;
    group.qtyBase -= Number(row.qtyBase ?? 0);
    group.revenue -= Number(row.refundAmount ?? 0);
    group.cogs -= cogsReversed;
    group.profit = group.revenue - Math.max(0, group.cogs);
    groups.set(key, group);
  }

  return [...groups.values()]
    .map((row) => {
      const cogs = Math.max(0, row.cogs);
      return { ...row, cogs, profit: row.revenue - cogs };
    })
    .sort((a, b) => b.profit - a.profit);
}

export function stockValuation(snapshot: ReportSnapshot) {
  const categoryNames = new Map(snapshot.categories.map((category) => [category.id, category.name]));
  const unitsByProduct = new Map<string, ProductUnit[]>();
  for (const unit of snapshot.productUnits ?? []) {
    unitsByProduct.set(unit.productId, [...(unitsByProduct.get(unit.productId) ?? []), unit]);
  }
  const products = snapshot.products
    .filter((product) => !product.deletedAt && product.isActive)
    .map((product) => {
      const stock = stockFor(snapshot.movements, product.id);
      const cost = Number(product.costPerBase ?? 0);
      // Goods kept in grams are priced per kilogram, so use that price: the
      // per-gram price is a whole shilling and can be far off.
      const choices = unitChoices(product, unitsByProduct.get(product.id) ?? [], snapshot.units ?? []);
      const primary = defaultChoice(choices);
      const price = primary.pricePerUnit / primary.factor;
      const onHand = Math.max(0, stock);
      return {
        productId: product.id,
        name: product.name,
        variant: product.variant ?? null,
        sku: product.sku ?? null,
        categoryName:
          (product.categoryId && categoryNames.get(product.categoryId)) || product.categoryName || null,
        stockBase: stock,
        stockQty: stock / primary.factor,
        unitSymbol: primary.unitSymbol,
        costPerBase: cost,
        costPerUnit: cost * primary.factor,
        pricePerBase: price,
        stockValue: lineCost(onHand, cost),
        retailValue: roundTZS(onHand * price),
        potentialProfit: roundTZS(onHand * Math.max(0, price - cost))
      };
    })
    .sort((a, b) => b.stockValue - a.stockValue);

  const totals = products.reduce(
    (sum, product) => ({
      products: sum.products + 1,
      stockValue: sum.stockValue + product.stockValue,
      retailValue: sum.retailValue + product.retailValue,
      potentialProfit: sum.potentialProfit + product.potentialProfit
    }),
    { products: 0, stockValue: 0, retailValue: 0, potentialProfit: 0 }
  );
  return { totals, products };
}

export interface SupplierPurchases {
  supplierId: string | null;
  supplier: string;
  purchases: number;
  landedCost: number;
  amountPaid: number;
  outstanding: number;
  history: Array<{
    id: string;
    reference: string | null;
    purchasedAt: string;
    total: number;
    paid: number;
    outstanding: number;
    paymentRecorded: boolean;
  }>;
}

export function purchaseReport(snapshot: ReportSnapshot, range: DateRange) {
  const purchases = (snapshot.purchases ?? []).filter(
    (purchase) => purchase.status === 'received' && inRange(purchase.purchasedAt, range)
  );
  const totals = purchases.reduce(
    (sum, purchase) => ({
      purchaseCount: sum.purchaseCount + 1,
      goodsCost: sum.goodsCost + Number(purchase.totalCost ?? 0),
      transportCost: sum.transportCost + Number(purchase.transportCost ?? 0),
      loadingCost: sum.loadingCost + Number(purchase.loadingCost ?? 0),
      otherCost: sum.otherCost + Number(purchase.otherCost ?? 0),
      extraCostTotal: sum.extraCostTotal + Number(purchase.extraCostTotal ?? 0)
    }),
    {
      purchaseCount: 0,
      goodsCost: 0,
      transportCost: 0,
      loadingCost: 0,
      otherCost: 0,
      extraCostTotal: 0
    }
  );
  const returns = (snapshot.purchaseReturns ?? []).filter((row) => inRange(row.createdAt, range));
  const returnsTotal = returns.reduce((sum, row) => sum + Number(row.creditAmount ?? 0), 0);
  const discount = purchases.reduce((sum, p) => sum + Number(p.discount ?? 0), 0);

  // Synced purchases carry only the supplier id, so names come from the list.
  const supplierNames = new Map((snapshot.suppliers ?? []).map((row) => [row.id, row.name]));
  const returned = returnsByPurchase(snapshot.purchaseReturns);
  const bySupplier = new Map<string, SupplierPurchases>();
  for (const purchase of [...purchases].sort((x, y) => y.purchasedAt.localeCompare(x.purchasedAt))) {
    const key = purchase.supplierId ?? 'none';
    const money = purchaseMoney(purchase, returned.get(purchase.id) ?? 0);
    const group = bySupplier.get(key) ?? {
      supplierId: purchase.supplierId,
      supplier:
        (purchase.supplierId && supplierNames.get(purchase.supplierId)) ||
        purchase.supplierName ||
        'No supplier',
      purchases: 0,
      landedCost: 0,
      amountPaid: 0,
      outstanding: 0,
      history: []
    };
    group.purchases += 1;
    group.landedCost += money.total;
    group.amountPaid += money.paid;
    group.outstanding += money.outstanding;
    group.history.push({
      id: purchase.id,
      reference: purchase.reference ?? null,
      purchasedAt: purchase.purchasedAt,
      total: money.total,
      paid: money.paid,
      outstanding: money.outstanding,
      paymentRecorded: money.paymentRecorded
    });
    bySupplier.set(key, group);
  }
  const suppliers = [...bySupplier.values()].sort((x, y) => y.landedCost - x.landedCost);

  return {
    ...totals,
    discount,
    landedCost: Math.max(0, totals.goodsCost + totals.extraCostTotal - discount),
    returnsCount: returns.length,
    returnsTotal,
    outstanding: suppliers.reduce((sum, row) => sum + row.outstanding, 0),
    netLandedCost: Math.max(0, totals.goodsCost + totals.extraCostTotal - discount - returnsTotal),
    bySupplier: suppliers,
    recent: purchases.slice(0, 10)
  };
}

export function lossReport(snapshot: ReportSnapshot, range: DateRange) {
  const groups = new Map<string, { reason: string; count: number; qtyBase: number; value: number }>();
  for (const movement of snapshot.movements) {
    if (
      movement.movementType !== 'adjustment' ||
      Number(movement.qtyBase) >= 0 ||
      !inRange(movement.createdAt, range)
    ) {
      continue;
    }
    const reason = movement.reason ?? 'other';
    const group = groups.get(reason) ?? { reason, count: 0, qtyBase: 0, value: 0 };
    group.count += 1;
    group.qtyBase += Math.abs(Number(movement.qtyBase));
    group.value += lineCost(Math.abs(Number(movement.qtyBase)), movement.unitCost ?? 0);
    groups.set(reason, group);
  }
  const byReason = [...groups.values()];
  const voided = snapshot.sales.filter(
    (sale) => sale.status === 'voided' && inRange(sale.soldAt, range)
  );
  return {
    totalLossValue: byReason.reduce((sum, row) => sum + row.value, 0),
    byReason,
    voidedSales: {
      count: voided.length,
      total: voided.reduce((sum, sale) => sum + Number(sale.total), 0)
    }
  };
}


const BALANCE_ACCOUNTS = ['cash', 'mpesa', 'tigopesa', 'airtel', 'bank'] as const;

const BALANCE_LABELS: Record<(typeof BALANCE_ACCOUNTS)[number], string> = {
  cash: 'Cash',
  mpesa: 'M-Pesa',
  tigopesa: 'Tigo Pesa',
  airtel: 'Airtel Money',
  bank: 'Bank'
};

export function accountBalances(snapshot: ReportSnapshot) {
  const completedSaleIds = new Set(
    snapshot.sales.filter((sale) => sale.status === 'completed').map((sale) => sale.id)
  );
  const inflows = new Map<string, number>();
  for (const payment of snapshot.payments) {
    if (payment.isReversed || !completedSaleIds.has(payment.saleId)) continue;
    inflows.set(payment.tender, (inflows.get(payment.tender) ?? 0) + Number(payment.amount));
  }
  const expensesBy = new Map<string, number>();
  for (const expense of snapshot.expenses) {
    if (expense.deletedAt) continue;
    expensesBy.set(
      expense.paidVia,
      (expensesBy.get(expense.paidVia) ?? 0) + Number(expense.amount)
    );
  }
  const refundsBy = new Map<string, number>();
  for (const row of snapshot.saleReturns ?? []) {
    const via = String(row.refundVia ?? 'cash');
    refundsBy.set(via, (refundsBy.get(via) ?? 0) + Number(row.refundAmount ?? row.refundTotal ?? 0));
  }
  const purchasesBy = new Map<string, number>();
  for (const purchase of snapshot.purchases ?? []) {
    if (purchase.status !== 'received' || !purchase.paidVia) continue;
    if (!BALANCE_ACCOUNTS.includes(purchase.paidVia as (typeof BALANCE_ACCOUNTS)[number])) continue;
    purchasesBy.set(
      purchase.paidVia,
      (purchasesBy.get(purchase.paidVia) ?? 0) + Number(purchase.amountPaid ?? 0)
    );
  }

  const accounts = BALANCE_ACCOUNTS.map((account) => {
    const inflow = inflows.get(account) ?? 0;
    const expenseOutflow = expensesBy.get(account) ?? 0;
    const purchaseOutflow = purchasesBy.get(account) ?? 0;
    const refundOutflow = refundsBy.get(account) ?? 0;
    const outflows = expenseOutflow + purchaseOutflow + refundOutflow;
    return {
      account,
      label: BALANCE_LABELS[account],
      inflows: inflow,
      outflows,
      expenseOutflows: expenseOutflow,
      purchaseOutflows: purchaseOutflow,
      refundOutflows: refundOutflow,
      net: inflow - outflows
    };
  });

  const totals = accounts.reduce(
    (sum, row) => ({
      inflows: sum.inflows + row.inflows,
      outflows: sum.outflows + row.outflows,
      net: sum.net + row.net
    }),
    { inflows: 0, outflows: 0, net: 0 }
  );

  let receivables = 0;
  for (const payment of snapshot.payments) {
    if (!payment.isReversed && payment.tender === 'credit' && completedSaleIds.has(payment.saleId)) {
      receivables += Number(payment.amount);
    }
  }

  return { accounts, totals, receivables };
}
