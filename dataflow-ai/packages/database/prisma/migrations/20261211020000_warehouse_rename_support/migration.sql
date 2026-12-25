-- Renaming a warehouse rewrites the legacy text references (inventory_movements.warehouse/target_warehouse,
-- products.default_warehouse, …) in one transaction. Balances are keyed by warehouse_id, so they do not change;
-- the rename sets `SET LOCAL app.skip_stock_recompute = 'on'` and these triggers then skip the (otherwise
-- per-row) recomputation. The flag is transaction-local and is still visible when deferred triggers fire at COMMIT.
CREATE OR REPLACE FUNCTION app.trg_inventory_movement_stock_balance()
RETURNS trigger LANGUAGE plpgsql SET search_path = app AS $$
BEGIN
  IF current_setting('app.skip_stock_recompute', true) = 'on' THEN RETURN NULL; END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM app.recompute_stock_balances(OLD.product_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id) THEN
    PERFORM app.recompute_stock_balances(NEW.product_id);
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION app.trg_product_stock_balance()
RETURNS trigger LANGUAGE plpgsql SET search_path = app AS $$
BEGIN
  IF current_setting('app.skip_stock_recompute', true) = 'on' THEN RETURN NULL; END IF;
  PERFORM app.recompute_stock_balances(NEW.id);
  RETURN NULL;
END $$;
