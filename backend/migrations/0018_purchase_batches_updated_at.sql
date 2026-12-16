ALTER TABLE purchase_batches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_purchase_batches_updated ON purchase_batches(updated_at);
