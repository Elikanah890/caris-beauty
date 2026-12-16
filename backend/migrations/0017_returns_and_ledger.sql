-- 0017_returns_and_ledger.sql — partial returns, offline batch sync

ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_movement_type_check;

ALTER TABLE stock_movements
  ADD CONSTRAINT stock_movements_movement_type_check
  CHECK (movement_type IN ('purchase', 'sale', 'adjustment', 'return', 'sale_void', 'opening', 'purchase_void', 'sale_return', 'purchase_return'));

CREATE TABLE IF NOT EXISTS sale_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  sale_item_id UUID NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  qty_base BIGINT NOT NULL CHECK (qty_base > 0),
  refund_amount BIGINT NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
  cost_per_base BIGINT NOT NULL DEFAULT 0 CHECK (cost_per_base >= 0),
  restocked BOOLEAN NOT NULL DEFAULT true,
  refund_via TEXT NOT NULL DEFAULT 'cash' CHECK (refund_via IN ('cash', 'mpesa', 'tigopesa', 'airtel', 'bank')),
  reason TEXT,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sale_returns_sale ON sale_returns(sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_returns_created ON sale_returns(created_at);

CREATE TABLE IF NOT EXISTS purchase_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id UUID NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  purchase_item_id UUID REFERENCES purchase_items(id) ON DELETE SET NULL,
  batch_id UUID REFERENCES purchase_batches(id) ON DELETE SET NULL,
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  qty_base BIGINT NOT NULL CHECK (qty_base > 0),
  credit_amount BIGINT NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  unit_cost BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  reason TEXT,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_purchase_returns_purchase ON purchase_returns(purchase_id);
CREATE INDEX IF NOT EXISTS idx_purchase_returns_created ON purchase_returns(created_at);
