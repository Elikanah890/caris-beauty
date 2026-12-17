-- 0021_exact_unit_costs.sql — keep fractional cost per base unit.
-- Costs are tracked per gram / millilitre / piece. A 50 kg bag at 120,000 TZS
-- costs 2.4 TZS per gram; rounding that to a whole shilling understated cost
-- of goods by 17%. Amounts of money (totals, payments, profit) stay whole TZS.
-- Existing rows keep their recorded values.

ALTER TABLE products          ALTER COLUMN cost_per_base        TYPE NUMERIC(18,6);
ALTER TABLE purchase_items    ALTER COLUMN cost_per_base        TYPE NUMERIC(18,6);
ALTER TABLE purchase_items    ALTER COLUMN actual_cost_per_base TYPE NUMERIC(18,6);
ALTER TABLE purchase_batches  ALTER COLUMN unit_cost            TYPE NUMERIC(18,6);
ALTER TABLE stock_movements   ALTER COLUMN unit_cost            TYPE NUMERIC(18,6);
ALTER TABLE sale_items        ALTER COLUMN cost_per_base        TYPE NUMERIC(18,6);
ALTER TABLE sale_returns      ALTER COLUMN cost_per_base        TYPE NUMERIC(18,6);
ALTER TABLE purchase_returns  ALTER COLUMN unit_cost            TYPE NUMERIC(18,6);
ALTER TABLE product_price_history ALTER COLUMN old_price        TYPE NUMERIC(18,6);
ALTER TABLE product_price_history ALTER COLUMN new_price        TYPE NUMERIC(18,6);
