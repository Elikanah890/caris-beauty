-- 0014_grocery_intelligence.sql — advanced purchasing, batches, AI providers and alerts
ALTER TABLE products ADD COLUMN IF NOT EXISTS segment TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS variant TEXT;

ALTER TABLE purchases ADD COLUMN IF NOT EXISTS transport_cost BIGINT NOT NULL DEFAULT 0 CHECK (transport_cost >= 0);
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS loading_cost BIGINT NOT NULL DEFAULT 0 CHECK (loading_cost >= 0);
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS other_cost BIGINT NOT NULL DEFAULT 0 CHECK (other_cost >= 0);
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS extra_cost_total BIGINT NOT NULL DEFAULT 0 CHECK (extra_cost_total >= 0);

ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS allocated_extra_cost BIGINT NOT NULL DEFAULT 0;
ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS actual_cost_per_base BIGINT NOT NULL DEFAULT 0;
ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS actual_line_total BIGINT NOT NULL DEFAULT 0;

UPDATE purchase_items
SET actual_cost_per_base = cost_per_base,
    actual_line_total = line_total
WHERE actual_line_total = 0;

ALTER TABLE business ADD COLUMN IF NOT EXISTS alert_whatsapp_number TEXT;

INSERT INTO units (id, name, symbol, is_base) VALUES
  ('00000000-0000-4000-8000-000000000016', 'bag', 'bag', false)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS purchase_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  purchase_id UUID REFERENCES purchases(id) ON DELETE SET NULL,
  purchase_item_id UUID REFERENCES purchase_items(id) ON DELETE SET NULL,
  supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL,
  batch_no TEXT NOT NULL,
  qty_received_base BIGINT NOT NULL,
  qty_remaining_base BIGINT NOT NULL,
  unit_cost BIGINT NOT NULL,
  purchased_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_purchase_batches_product
  ON purchase_batches(product_id, purchased_at, created_at);

CREATE TABLE IF NOT EXISTS sale_batch_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  sale_item_id UUID REFERENCES sale_items(id) ON DELETE CASCADE,
  batch_id UUID NOT NULL REFERENCES purchase_batches(id) ON DELETE CASCADE,
  product_id UUID NOT NULL,
  qty_base BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sale_batch_allocations_sale
  ON sale_batch_allocations(sale_id);

CREATE TABLE IF NOT EXISTS ai_settings (
  id INT PRIMARY KEY DEFAULT 1,
  default_provider TEXT NOT NULL DEFAULT 'grok' CHECK (default_provider IN ('grok', 'openai', 'claude', 'deepseek')),
  default_model TEXT NOT NULL DEFAULT 'grok-3-mini',
  fallback_enabled BOOLEAN NOT NULL DEFAULT true,
  monthly_budget_usd NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (monthly_budget_usd >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO ai_settings (id, default_provider, default_model, fallback_enabled, monthly_budget_usd)
VALUES (1, 'grok', 'grok-3-mini', true, 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS ai_provider_configs (
  provider TEXT PRIMARY KEY CHECK (provider IN ('grok', 'openai', 'claude', 'deepseek')),
  api_key_encrypted TEXT,
  model TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_usage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  model TEXT,
  input_tokens INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  estimated_cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
  success BOOLEAN NOT NULL DEFAULT true,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_created_at ON ai_usage(created_at DESC);
