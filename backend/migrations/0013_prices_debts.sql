-- 0013_prices_debts.sql — price change history and debt corrections
CREATE TABLE IF NOT EXISTS product_price_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  price_type TEXT NOT NULL CHECK (price_type IN ('selling', 'purchase', 'selling_unit')),
  product_unit_id UUID REFERENCES product_units(id) ON DELETE SET NULL,
  unit_symbol TEXT,
  old_price BIGINT,
  new_price BIGINT,
  reason TEXT,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_product_price_history_product
  ON product_price_history(product_id, created_at DESC);

CREATE TABLE IF NOT EXISTS debt_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('change_tender', 'void')),
  old_tender TEXT NOT NULL,
  new_tender TEXT,
  amount BIGINT NOT NULL,
  reason TEXT NOT NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_debt_corrections_customer
  ON debt_corrections(customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_debt_corrections_payment
  ON debt_corrections(payment_id);
