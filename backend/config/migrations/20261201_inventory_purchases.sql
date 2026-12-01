-- Durable feed and vaccine purchase events with atomic inventory updates.
-- Run after the existing feed stock and vaccine stock-lot migrations.
BEGIN;

-- Keep transaction-time unit prices precise enough to represent total / quantity.
-- These widen scale without changing existing stored price values.
ALTER TABLE public.feed_stocks
  ALTER COLUMN unit_price TYPE numeric(14,6) USING unit_price::numeric(14,6);
ALTER TABLE public.feed_records
  ALTER COLUMN unit_price_at_usage TYPE numeric(14,6) USING unit_price_at_usage::numeric(14,6);
ALTER TABLE public.vaccine_stock_lots
  ALTER COLUMN price_per_dose TYPE numeric(14,6) USING price_per_dose::numeric(14,6);
ALTER TABLE public.vaccine_stocks
  ALTER COLUMN price_per_dose TYPE numeric(14,6) USING price_per_dose::numeric(14,6);
ALTER TABLE public.vaccination_records
  ALTER COLUMN price_per_dose_at_usage TYPE numeric(14,6) USING price_per_dose_at_usage::numeric(14,6);

CREATE UNIQUE INDEX IF NOT EXISTS feed_stocks_owner_id_id_unique_idx
  ON public.feed_stocks (owner_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS vaccine_stock_lots_owner_id_id_unique_idx
  ON public.vaccine_stock_lots (owner_id, id);

CREATE TABLE IF NOT EXISTS public.inventory_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  purchase_type text NOT NULL CHECK (purchase_type IN ('feed', 'vaccine')),
  item_name text NOT NULL CHECK (length(trim(item_name)) BETWEEN 1 AND 100),
  quantity numeric(12,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL CHECK (unit IN ('kg', 'dose')),
  unit_price numeric(14,6) NOT NULL CHECK (unit_price >= 0),
  total_amount numeric(14,2) NOT NULL CHECK (total_amount >= 0),
  purchase_date date NOT NULL CHECK (purchase_date <= CURRENT_DATE),
  expiry_date date,
  inventory_reference uuid NOT NULL,
  feed_stock_id uuid,
  vaccine_stock_lot_id uuid,
  notes text CHECK (notes IS NULL OR length(notes) <= 5000),
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_purchases_idempotency_unique UNIQUE (owner_id, idempotency_key),
  CONSTRAINT inventory_purchases_expiry_check CHECK (expiry_date IS NULL OR expiry_date >= purchase_date),
  CONSTRAINT inventory_purchases_inventory_reference_check CHECK (
    (purchase_type = 'feed' AND unit = 'kg' AND feed_stock_id IS NOT NULL
      AND vaccine_stock_lot_id IS NULL AND inventory_reference = feed_stock_id AND expiry_date IS NULL)
    OR
    (purchase_type = 'vaccine' AND unit = 'dose' AND vaccine_stock_lot_id IS NOT NULL
      AND feed_stock_id IS NULL AND inventory_reference = vaccine_stock_lot_id AND expiry_date IS NOT NULL)
  ),
  CONSTRAINT inventory_purchases_feed_stock_owner_fk
    FOREIGN KEY (owner_id, feed_stock_id)
    REFERENCES public.feed_stocks (owner_id, id) ON DELETE RESTRICT,
  CONSTRAINT inventory_purchases_vaccine_lot_owner_fk
    FOREIGN KEY (owner_id, vaccine_stock_lot_id)
    REFERENCES public.vaccine_stock_lots (owner_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS inventory_purchases_owner_date_idx
  ON public.inventory_purchases (owner_id, purchase_date DESC, id);
CREATE INDEX IF NOT EXISTS inventory_purchases_owner_type_date_idx
  ON public.inventory_purchases (owner_id, purchase_type, purchase_date DESC);

ALTER TABLE public.inventory_purchases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_purchases_owner_policy ON public.inventory_purchases;
CREATE POLICY inventory_purchases_owner_policy ON public.inventory_purchases
  FOR ALL USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());
REVOKE ALL ON public.inventory_purchases FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.inventory_purchases TO service_role;

COMMENT ON TABLE public.inventory_purchases IS
  'Actual feed and vaccine purchase transactions only. Opening balances, stock corrections, and imported inventory must not be inserted here.';
COMMENT ON COLUMN public.inventory_purchases.inventory_reference IS
  'UUID of the feed stock row or vaccine stock lot created/updated atomically with this purchase.';
COMMENT ON COLUMN public.inventory_purchases.unit_price IS
  'Transaction-time unit price calculated as total_amount / quantity and rounded to six decimal places.';

CREATE OR REPLACE FUNCTION public.record_inventory_purchase(
  p_owner_id uuid,
  p_purchase_type text,
  p_item_name text,
  p_quantity numeric,
  p_total_amount numeric,
  p_purchase_date date,
  p_expiry_date date,
  p_notes text,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item_name text := NULLIF(trim(p_item_name), '');
  v_notes text := NULLIF(trim(p_notes), '');
  v_unit text;
  v_unit_price numeric(14,6);
  v_feed_stock public.feed_stocks%ROWTYPE;
  v_vaccine_lot public.vaccine_stock_lots%ROWTYPE;
  v_vaccine_stock public.vaccine_stocks%ROWTYPE;
  v_existing public.inventory_purchases%ROWTYPE;
  v_purchase public.inventory_purchases%ROWTYPE;
  v_inventory jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Inventory purchase RPC is restricted to the backend service role'
      USING ERRCODE = '42501';
  END IF;
  IF p_owner_id IS NULL OR p_purchase_type IS NULL OR p_purchase_type NOT IN ('feed', 'vaccine')
    OR v_item_name IS NULL OR length(v_item_name) > 100
    OR p_quantity IS NULL OR p_quantity <= 0
    OR p_total_amount IS NULL OR p_total_amount < 0
    OR p_total_amount <> round(p_total_amount, 2)
    OR p_total_amount > 999999999999.99
    OR p_purchase_date IS NULL OR p_purchase_date > CURRENT_DATE
    OR p_idempotency_key IS NULL
    OR v_notes IS NOT NULL AND length(v_notes) > 5000 THEN
    RAISE EXCEPTION 'Owner, purchase type, item, positive quantity, non-negative total, actual date, and idempotency key are required'
      USING ERRCODE = '22023';
  END IF;
  IF p_purchase_type = 'vaccine' AND (
    p_quantity <> trunc(p_quantity) OR p_quantity > 10000
    OR p_expiry_date IS NULL OR p_expiry_date < p_purchase_date OR p_expiry_date < CURRENT_DATE
  ) THEN
    RAISE EXCEPTION 'Vaccine quantity must be a whole number up to 10000 and expiry cannot precede purchase date'
      USING ERRCODE = '22023';
  END IF;
  IF p_purchase_type = 'feed' AND (p_quantity > 1000000 OR p_quantity <> round(p_quantity, 3) OR p_expiry_date IS NOT NULL) THEN
    RAISE EXCEPTION 'Feed quantity is outside the supported range or expiry was supplied'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize requests sharing an owner/key so retries cannot add stock twice.
  PERFORM pg_advisory_xact_lock(hashtext(p_owner_id::text), hashtext(p_idempotency_key::text));
  SELECT * INTO v_existing
  FROM public.inventory_purchases
  WHERE owner_id = p_owner_id AND idempotency_key = p_idempotency_key
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.purchase_type <> p_purchase_type
      OR v_existing.item_name <> v_item_name
      OR v_existing.quantity <> p_quantity
      OR v_existing.total_amount <> p_total_amount
      OR v_existing.purchase_date <> p_purchase_date
      OR v_existing.expiry_date IS DISTINCT FROM p_expiry_date
      OR v_existing.notes IS DISTINCT FROM v_notes THEN
      RAISE EXCEPTION 'Idempotency key was already used for a different inventory purchase'
        USING ERRCODE = '23505';
    END IF;
    IF p_purchase_type = 'feed' THEN
      SELECT to_jsonb(s) INTO v_inventory FROM public.feed_stocks s
      WHERE s.owner_id = p_owner_id AND s.id = v_existing.feed_stock_id;
    ELSE
      SELECT to_jsonb(l) INTO v_inventory FROM public.vaccine_stock_lots l
      WHERE l.owner_id = p_owner_id AND l.id = v_existing.vaccine_stock_lot_id;
    END IF;
    RETURN jsonb_build_object('purchase', to_jsonb(v_existing), 'inventory', v_inventory, 'duplicate', true);
  END IF;

  v_unit := CASE WHEN p_purchase_type = 'feed' THEN 'kg' ELSE 'dose' END;
  v_unit_price := round((p_total_amount / p_quantity)::numeric, 6);

  IF p_purchase_type = 'feed' THEN
    INSERT INTO public.feed_stocks (
      owner_id, feed_type, stock_quantity, unit_price, last_updated, notes, updated_at
    ) VALUES (
      p_owner_id, v_item_name, p_quantity, v_unit_price, p_purchase_date, v_notes, now()
    )
    ON CONFLICT (owner_id, feed_type)
    DO UPDATE SET
      stock_quantity = public.feed_stocks.stock_quantity + EXCLUDED.stock_quantity,
      unit_price = EXCLUDED.unit_price,
      last_updated = EXCLUDED.last_updated,
      notes = COALESCE(EXCLUDED.notes, public.feed_stocks.notes),
      updated_at = now()
    RETURNING * INTO v_feed_stock;

    INSERT INTO public.inventory_purchases (
      owner_id, purchase_type, item_name, quantity, unit, unit_price, total_amount,
      purchase_date, inventory_reference, feed_stock_id, notes, idempotency_key
    ) VALUES (
      p_owner_id, p_purchase_type, v_item_name, p_quantity, v_unit, v_unit_price, p_total_amount,
      p_purchase_date, v_feed_stock.id, v_feed_stock.id, v_notes, p_idempotency_key
    ) RETURNING * INTO v_purchase;
    v_inventory := to_jsonb(v_feed_stock);
  ELSE
    INSERT INTO public.vaccine_stock_lots (
      owner_id, vaccine_name, stock_quantity, expiry_date, price_per_dose, notes, updated_at
    ) VALUES (
      p_owner_id, v_item_name, p_quantity, p_expiry_date, v_unit_price, v_notes, now()
    ) RETURNING * INTO v_vaccine_lot;

    INSERT INTO public.vaccine_stocks (
      owner_id, vaccine_name, stock_quantity, expiry_date, price_per_dose, notes, updated_at
    ) VALUES (
      p_owner_id, v_item_name, p_quantity, p_expiry_date, v_unit_price, v_notes, now()
    )
    ON CONFLICT (owner_id, vaccine_name)
    DO UPDATE SET
      stock_quantity = public.vaccine_stocks.stock_quantity + EXCLUDED.stock_quantity,
      expiry_date = CASE
        WHEN public.vaccine_stocks.expiry_date IS NULL THEN EXCLUDED.expiry_date
        WHEN EXCLUDED.expiry_date IS NULL THEN public.vaccine_stocks.expiry_date
        ELSE LEAST(public.vaccine_stocks.expiry_date, EXCLUDED.expiry_date)
      END,
      price_per_dose = EXCLUDED.price_per_dose,
      notes = COALESCE(EXCLUDED.notes, public.vaccine_stocks.notes),
      updated_at = now()
    RETURNING * INTO v_vaccine_stock;

    INSERT INTO public.inventory_purchases (
      owner_id, purchase_type, item_name, quantity, unit, unit_price, total_amount,
      purchase_date, expiry_date, inventory_reference, vaccine_stock_lot_id, notes, idempotency_key
    ) VALUES (
      p_owner_id, p_purchase_type, v_item_name, p_quantity, v_unit, v_unit_price, p_total_amount,
      p_purchase_date, p_expiry_date, v_vaccine_lot.id, v_vaccine_lot.id, v_notes, p_idempotency_key
    ) RETURNING * INTO v_purchase;
    v_inventory := to_jsonb(v_vaccine_lot) || jsonb_build_object('aggregate_stock', to_jsonb(v_vaccine_stock));
  END IF;

  RETURN jsonb_build_object('purchase', to_jsonb(v_purchase), 'inventory', v_inventory, 'duplicate', false);
END;
$$;

REVOKE ALL ON FUNCTION public.record_inventory_purchase(uuid, text, text, numeric, numeric, date, date, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_inventory_purchase(uuid, text, text, numeric, numeric, date, date, text, uuid)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
