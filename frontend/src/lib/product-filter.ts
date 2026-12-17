interface FilterableProduct {
  name: string;
  variant?: string | null;
  segment?: string | null;
  sku?: string | null;
  barcode?: string | null;
  categoryId?: string | null;
  categoryName?: string | null;
}

export function productSegments(products: FilterableProduct[]): string[] {
  const segments = products.map((product) => product.segment?.trim()).filter((value): value is string => Boolean(value));
  return [...new Set(segments)].sort((a, b) => a.localeCompare(b));
}

/** Every search word must appear somewhere in the name, variant, segment, category, SKU or barcode. */
export function filterProducts<T extends FilterableProduct>(
  products: T[],
  filter: { search?: string; categoryId?: string; segment?: string }
): T[] {
  const words = (filter.search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return products.filter((product) => {
    if (filter.categoryId && product.categoryId !== filter.categoryId) return false;
    if (filter.segment && product.segment?.trim() !== filter.segment) return false;
    const text = [product.name, product.variant, product.segment, product.categoryName, product.sku, product.barcode]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
