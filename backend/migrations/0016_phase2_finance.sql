-- 0016_phase2_finance.sql — purchase voiding, purchase payments, true profit support

ALTER TABLE purchases ADD COLUMN IF NOT EXISTS paid_via TEXT
  CHECK (paid_via IS NULL OR paid_via IN ('cash', 'mpesa', 'tigopesa', 'airtel', 'bank'));

ALTER TABLE purchases ADD COLUMN IF NOT EXISTS amount_paid BIGINT NOT NULL DEFAULT 0
  CHECK (amount_paid >= 0);

ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_movement_type_check;

ALTER TABLE stock_movements
  ADD CONSTRAINT stock_movements_movement_type_check
  CHECK (movement_type IN ('purchase', 'sale', 'adjustment', 'return', 'sale_void', 'opening', 'purchase_void'));

CREATE INDEX IF NOT EXISTS idx_purchase_batches_product_date
  ON purchase_batches(product_id, purchased_at DESC);

CREATE INDEX IF NOT EXISTS idx_sale_batch_alloc_sale
  ON sale_batch_allocations(sale_id);

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_created
  ON stock_movements(product_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_sold_at_status
  ON sales(sold_at, status);

CREATE INDEX IF NOT EXISTS idx_purchases_purchased_at
  ON purchases(purchased_at DESC);
