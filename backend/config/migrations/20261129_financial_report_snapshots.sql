-- Persist the backend-calculated values shown in the Reports financial summary.
-- The API recomputes each requested scope from source rows and upserts the snapshot.
BEGIN;

CREATE TABLE IF NOT EXISTS public.financial_report_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    from_date DATE NOT NULL,
    to_date DATE NOT NULL,
    batch_id UUID REFERENCES public.pig_batches(id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL,
    selected_price_per_kg NUMERIC(12,2),
    reference_price_per_kg NUMERIC(12,2),
    price_source TEXT,
    actual_revenue NUMERIC(14,2),
    recorded_expenses NUMERIC(14,2),
    recorded_profit NUMERIC(14,2),
    feed_usage_cost NUMERIC(14,2),
    vaccine_usage_cost NUMERIC(14,2),
    total_recorded_costs NUMERIC(14,2),
    standing_weight_kg NUMERIC(14,2),
    standing_value NUMERIC(16,2),
    standing_value_less_costs NUMERIC(16,2),
    price_per_kg NUMERIC(12,2),
    price_basis TEXT,
    missing_feed_cost_count INTEGER NOT NULL DEFAULT 0 CHECK (missing_feed_cost_count >= 0),
    missing_vaccine_cost_count INTEGER NOT NULL DEFAULT 0 CHECK (missing_vaccine_cost_count >= 0),
    sales_available BOOLEAN NOT NULL DEFAULT FALSE,
    standing_value_available BOOLEAN NOT NULL DEFAULT FALSE,
    total_recorded_costs_available BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (from_date <= to_date),
    UNIQUE (owner_id, scope_key)
);

CREATE INDEX IF NOT EXISTS financial_report_snapshots_owner_updated_idx
    ON public.financial_report_snapshots(owner_id, updated_at DESC);

ALTER TABLE public.financial_report_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.financial_report_snapshots FROM anon, authenticated;
GRANT ALL ON public.financial_report_snapshots TO service_role;

COMMIT;
