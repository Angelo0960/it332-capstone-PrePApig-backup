-- Run after 20261129_financial_report_snapshots.sql and the source cost migrations.
-- Adds an explicit separation between purchase outflow and consumption-basis costs.
BEGIN;

ALTER TABLE public.financial_report_snapshots
    ADD COLUMN IF NOT EXISTS inventory_purchase_expenditure numeric(14,2),
    ADD COLUMN IF NOT EXISTS operational_recorded_expenses numeric(14,2),
    ADD COLUMN IF NOT EXISTS total_operating_costs numeric(14,2),
    ADD COLUMN IF NOT EXISTS financial_indicators jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS missing_expense_amount_count integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS total_operating_costs_available boolean NOT NULL DEFAULT false;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'financial_report_snapshots_missing_expense_amount_count_check'
          AND conrelid = 'public.financial_report_snapshots'::regclass
    ) THEN
        ALTER TABLE public.financial_report_snapshots
            ADD CONSTRAINT financial_report_snapshots_missing_expense_amount_count_check
            CHECK (missing_expense_amount_count >= 0);
    END IF;
END;
$$;

COMMENT ON COLUMN public.financial_report_snapshots.recorded_expenses IS
    'All manually recorded expense outflows, including categorized inventory purchases.';
COMMENT ON COLUMN public.financial_report_snapshots.inventory_purchase_expenditure IS
    'Expense outflows classified as tracked feed/vaccine inventory purchases; not added again to consumption-basis operating costs.';
COMMENT ON COLUMN public.financial_report_snapshots.total_operating_costs IS
    'Non-inventory recorded expenses plus feed/vaccine usage valued at transaction-time prices.';

COMMIT;
