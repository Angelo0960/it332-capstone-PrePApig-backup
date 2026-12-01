-- Stable, owner-scoped Pig IDs in the form PIG-BBB-NNN.
-- UUID primary keys and all existing foreign-key relationships remain unchanged.
-- The registry and counters deliberately have no pig/batch foreign keys so IDs
-- stay reserved after pigs or batches are deleted.
BEGIN;

ALTER TABLE public.pig_batches
  ADD COLUMN IF NOT EXISTS pig_id_batch_number integer;
ALTER TABLE public.pigs
  ADD COLUMN IF NOT EXISTS pig_number integer,
  ADD COLUMN IF NOT EXISTS pig_identifier text,
  ADD COLUMN IF NOT EXISTS pig_identifier_scope_owner_id uuid;

CREATE TABLE IF NOT EXISTS public.pig_identifier_batch_counters (
  scope_owner_id uuid PRIMARY KEY,
  last_batch_number integer NOT NULL CHECK (last_batch_number BETWEEN 0 AND 999)
);
CREATE TABLE IF NOT EXISTS public.pig_identifier_pig_counters (
  scope_owner_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  last_pig_number integer NOT NULL CHECK (last_pig_number BETWEEN 0 AND 999),
  PRIMARY KEY (scope_owner_id, batch_id)
);
CREATE TABLE IF NOT EXISTS public.pig_identifier_registry (
  scope_owner_id uuid NOT NULL,
  pig_identifier text NOT NULL CHECK (pig_identifier ~ '^PIG-[0-9]{3}-[0-9]{3}$'),
  pig_uuid uuid NOT NULL UNIQUE,
  batch_id uuid NOT NULL,
  batch_number integer NOT NULL CHECK (batch_number BETWEEN 1 AND 999),
  pig_number integer NOT NULL CHECK (pig_number BETWEEN 1 AND 999),
  allocated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope_owner_id, pig_identifier)
);

ALTER TABLE public.pig_identifier_batch_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pig_identifier_pig_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pig_identifier_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pig_identifier_batch_counters FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.pig_identifier_pig_counters FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.pig_identifier_registry FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  v_unowned_scope uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.pig_batches
    GROUP BY COALESCE(owner_id, v_unowned_scope)
    HAVING count(*) > 999
  ) THEN
    RAISE EXCEPTION 'Pig IDs support at most 999 batches per farm owner';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pig_batches
    WHERE batch_code ~* '^batch-?[0-9]+$'
      AND substring(trim(batch_code) FROM '([0-9]+)$')::numeric NOT BETWEEN 1 AND 999
  ) THEN
    RAISE EXCEPTION 'Numeric batch codes must be between Batch-01 and Batch-999 before Pig IDs can be assigned';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pigs
    GROUP BY batch_id
    HAVING count(*) > 999
  ) THEN
    RAISE EXCEPTION 'Pig IDs support at most 999 pigs per batch';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pigs p
    LEFT JOIN public.pig_batches b ON b.id = p.batch_id
    WHERE p.batch_id IS NULL OR b.id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot assign Pig IDs: one or more pigs have no existing batch';
  END IF;
END;
$$;

-- Preserve already assigned values. For existing canonical Batch-N codes, retain
-- their numeric suffix; assign custom or conflicting names after the reserved
-- numbers in deterministic creation order.
WITH candidates AS (
  SELECT b.id,
         COALESCE(b.owner_id, '00000000-0000-0000-0000-000000000000'::uuid) AS scope_owner_id,
         b.created_at,
         CASE
           WHEN trim(b.batch_code) ~* '^batch-?[0-9]+$'
             THEN substring(trim(b.batch_code) FROM '([0-9]+)$')::integer
         END AS candidate_number,
         count(*) OVER (
           PARTITION BY COALESCE(b.owner_id, '00000000-0000-0000-0000-000000000000'::uuid),
             CASE
               WHEN trim(b.batch_code) ~* '^batch-?[0-9]+$'
                 THEN substring(trim(b.batch_code) FROM '([0-9]+)$')::integer
             END
         ) AS candidate_count
  FROM public.pig_batches b
  WHERE b.pig_id_batch_number IS NULL
), preferred AS (
  SELECT c.*,
         CASE
           WHEN c.candidate_number BETWEEN 1 AND 999
            AND c.candidate_count = 1
            AND NOT EXISTS (
              SELECT 1 FROM public.pig_batches assigned
              WHERE COALESCE(assigned.owner_id, '00000000-0000-0000-0000-000000000000'::uuid) = c.scope_owner_id
                AND assigned.pig_id_batch_number = c.candidate_number
            )
           THEN c.candidate_number
         END AS preferred_number
  FROM candidates c
), scopes AS (
  SELECT COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid) AS scope_owner_id
  FROM public.pig_batches
  GROUP BY COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid)
), existing_max AS (
  SELECT COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid) AS scope_owner_id,
         max(pig_id_batch_number) AS max_number
  FROM public.pig_batches
  WHERE pig_id_batch_number IS NOT NULL
  GROUP BY COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid)
), preferred_max AS (
  SELECT scope_owner_id, max(preferred_number) AS max_number
  FROM preferred
  WHERE preferred_number IS NOT NULL
  GROUP BY scope_owner_id
), scope_max AS (
  SELECT s.scope_owner_id,
         GREATEST(COALESCE(e.max_number, 0), COALESCE(p.max_number, 0)) AS max_number
  FROM scopes s
  LEFT JOIN existing_max e ON e.scope_owner_id = s.scope_owner_id
  LEFT JOIN preferred_max p ON p.scope_owner_id = s.scope_owner_id
), fallback AS (
  SELECT p.id,
         m.max_number + row_number() OVER (PARTITION BY p.scope_owner_id ORDER BY p.created_at NULLS FIRST, p.id) AS assigned_number
  FROM preferred p
  JOIN scope_max m ON m.scope_owner_id = p.scope_owner_id
  WHERE p.preferred_number IS NULL
), assignments AS (
  SELECT id, preferred_number AS assigned_number
  FROM preferred
  WHERE preferred_number IS NOT NULL
  UNION ALL
  SELECT id, assigned_number FROM fallback
)
UPDATE public.pig_batches b
SET pig_id_batch_number = assignments.assigned_number
FROM assignments
WHERE b.id = assignments.id;

-- Number existing pigs deterministically within each batch; UUIDs are untouched.
WITH existing_max AS (
  SELECT batch_id, max(pig_number) AS max_number
  FROM public.pigs
  WHERE pig_number IS NOT NULL
  GROUP BY batch_id
), missing AS (
  SELECT p.id,
         COALESCE(m.max_number, 0)
           + row_number() OVER (PARTITION BY p.batch_id ORDER BY p.created_at NULLS FIRST, p.id) AS assigned_number
  FROM public.pigs p
  LEFT JOIN existing_max m ON m.batch_id = p.batch_id
  WHERE p.pig_number IS NULL
)
UPDATE public.pigs p
SET pig_number = missing.assigned_number
FROM missing
WHERE p.id = missing.id;

UPDATE public.pigs p
SET pig_identifier_scope_owner_id = COALESCE(b.owner_id, '00000000-0000-0000-0000-000000000000'::uuid),
    pig_identifier = COALESCE(
      p.pig_identifier,
      format('PIG-%s-%s', lpad(b.pig_id_batch_number::text, 3, '0'), lpad(p.pig_number::text, 3, '0'))
    )
FROM public.pig_batches b
WHERE b.id = p.batch_id
  AND (p.pig_identifier IS NULL OR p.pig_identifier_scope_owner_id IS NULL);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.pig_batches
    WHERE pig_id_batch_number IS NULL OR pig_id_batch_number NOT BETWEEN 1 AND 999
  ) THEN
    RAISE EXCEPTION 'Invalid or missing batch sequence while assigning Pig IDs';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pigs p
    JOIN public.pig_batches b ON b.id = p.batch_id
    WHERE p.pig_number IS NULL OR p.pig_number NOT BETWEEN 1 AND 999
       OR p.pig_identifier_scope_owner_id IS NULL
       OR p.pig_identifier !~ '^PIG-[0-9]{3}-[0-9]{3}$'
       OR p.pig_identifier <> format('PIG-%s-%s', lpad(b.pig_id_batch_number::text, 3, '0'), lpad(p.pig_number::text, 3, '0'))
  ) THEN
    RAISE EXCEPTION 'Existing Pig ID data is invalid or inconsistent with its batch';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pigs
    GROUP BY pig_identifier_scope_owner_id, pig_identifier
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate Pig IDs exist within a farm owner scope';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pig_identifier_registry r
    JOIN public.pigs p ON p.id = r.pig_uuid
    WHERE r.scope_owner_id IS DISTINCT FROM p.pig_identifier_scope_owner_id
       OR r.pig_identifier IS DISTINCT FROM p.pig_identifier
       OR r.batch_id IS DISTINCT FROM p.batch_id
       OR r.pig_number IS DISTINCT FROM p.pig_number
  ) THEN
    RAISE EXCEPTION 'Pig ID registry conflicts with an existing pig record';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pigs p
    JOIN public.pig_identifier_registry r
      ON r.scope_owner_id = p.pig_identifier_scope_owner_id
     AND r.pig_identifier = p.pig_identifier
    WHERE r.pig_uuid IS DISTINCT FROM p.id
  ) THEN
    RAISE EXCEPTION 'An existing Pig ID is already reserved for another pig';
  END IF;
END;
$$;

ALTER TABLE public.pig_batches ALTER COLUMN pig_id_batch_number SET NOT NULL;
ALTER TABLE public.pigs
  ALTER COLUMN pig_number SET NOT NULL,
  ALTER COLUMN pig_identifier SET NOT NULL,
  ALTER COLUMN pig_identifier_scope_owner_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS pig_batches_pig_id_batch_number_scope_uidx
  ON public.pig_batches (
    (COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid)),
    pig_id_batch_number
  );
CREATE UNIQUE INDEX IF NOT EXISTS pigs_pig_identifier_scope_uidx
  ON public.pigs (pig_identifier_scope_owner_id, pig_identifier);
CREATE UNIQUE INDEX IF NOT EXISTS pigs_batch_pig_number_uidx
  ON public.pigs (batch_id, pig_number);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.pig_batches'::regclass AND conname = 'pig_batches_pig_id_batch_number_check') THEN
    ALTER TABLE public.pig_batches ADD CONSTRAINT pig_batches_pig_id_batch_number_check CHECK (pig_id_batch_number BETWEEN 1 AND 999);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.pigs'::regclass AND conname = 'pigs_pig_number_check') THEN
    ALTER TABLE public.pigs ADD CONSTRAINT pigs_pig_number_check CHECK (pig_number BETWEEN 1 AND 999);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.pigs'::regclass AND conname = 'pigs_pig_identifier_format_check') THEN
    ALTER TABLE public.pigs ADD CONSTRAINT pigs_pig_identifier_format_check CHECK (pig_identifier ~ '^PIG-[0-9]{3}-[0-9]{3}$');
  END IF;
END;
$$;

-- Recreate allocation history from existing pigs; rows intentionally outlive
-- deleted pigs and batches, preserving the no-reuse guarantee.
INSERT INTO public.pig_identifier_registry (
  scope_owner_id, pig_identifier, pig_uuid, batch_id, batch_number, pig_number
)
SELECT pig_identifier_scope_owner_id, pig_identifier, id, batch_id,
       (substring(pig_identifier FROM 5 FOR 3))::integer, pig_number
FROM public.pigs
ON CONFLICT (scope_owner_id, pig_identifier) DO NOTHING;

INSERT INTO public.pig_identifier_batch_counters (scope_owner_id, last_batch_number)
SELECT COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), max(pig_id_batch_number)
FROM public.pig_batches
GROUP BY COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid)
ON CONFLICT (scope_owner_id) DO UPDATE
SET last_batch_number = GREATEST(public.pig_identifier_batch_counters.last_batch_number, EXCLUDED.last_batch_number);

INSERT INTO public.pig_identifier_pig_counters (scope_owner_id, batch_id, last_pig_number)
SELECT COALESCE(b.owner_id, '00000000-0000-0000-0000-000000000000'::uuid), p.batch_id, max(p.pig_number)
FROM public.pigs p
JOIN public.pig_batches b ON b.id = p.batch_id
GROUP BY COALESCE(b.owner_id, '00000000-0000-0000-0000-000000000000'::uuid), p.batch_id
ON CONFLICT (scope_owner_id, batch_id) DO UPDATE
SET last_pig_number = GREATEST(public.pig_identifier_pig_counters.last_pig_number, EXCLUDED.last_pig_number);

CREATE OR REPLACE FUNCTION public.assign_pig_id_batch_number()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_scope_owner_id uuid := COALESCE(NEW.owner_id, '00000000-0000-0000-0000-000000000000'::uuid);
  v_batch_number integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id
       OR NEW.pig_id_batch_number IS DISTINCT FROM OLD.pig_id_batch_number THEN
      RAISE EXCEPTION 'Batch owner and Pig ID batch number are immutable';
    END IF;
    RETURN NEW;
  END IF;

  INSERT INTO public.pig_identifier_batch_counters (scope_owner_id, last_batch_number)
  VALUES (v_scope_owner_id, 1)
  ON CONFLICT (scope_owner_id) DO UPDATE
    SET last_batch_number = public.pig_identifier_batch_counters.last_batch_number + 1
  RETURNING last_batch_number INTO v_batch_number;

  IF v_batch_number > 999 THEN
    RAISE EXCEPTION 'Pig ID batch sequence exhausted for this farm (maximum 999)';
  END IF;
  NEW.pig_id_batch_number := v_batch_number;
  NEW.batch_code := 'Batch-' || lpad(v_batch_number::text, 2, '0');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.assign_pig_identifier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_scope_owner_id uuid;
  v_batch_owner_id uuid;
  v_batch_number integer;
  v_pig_number integer;
  v_identifier text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
       OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
       OR NEW.pig_number IS DISTINCT FROM OLD.pig_number
       OR NEW.pig_identifier IS DISTINCT FROM OLD.pig_identifier
       OR NEW.pig_identifier_scope_owner_id IS DISTINCT FROM OLD.pig_identifier_scope_owner_id THEN
      RAISE EXCEPTION 'Pig UUID, owner, batch, and Pig ID are immutable';
    END IF;
    RETURN NEW;
  END IF;

  SELECT b.owner_id, b.pig_id_batch_number
  INTO v_batch_owner_id, v_batch_number
  FROM public.pig_batches b
  WHERE b.id = NEW.batch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot assign Pig ID: batch not found';
  END IF;
  IF NEW.owner_id IS DISTINCT FROM v_batch_owner_id THEN
    RAISE EXCEPTION 'Pig owner must match the batch owner';
  END IF;

  v_scope_owner_id := COALESCE(v_batch_owner_id, '00000000-0000-0000-0000-000000000000'::uuid);
  INSERT INTO public.pig_identifier_pig_counters (scope_owner_id, batch_id, last_pig_number)
  VALUES (v_scope_owner_id, NEW.batch_id, 1)
  ON CONFLICT (scope_owner_id, batch_id) DO UPDATE
    SET last_pig_number = public.pig_identifier_pig_counters.last_pig_number + 1
  RETURNING last_pig_number INTO v_pig_number;

  IF v_pig_number > 999 THEN
    RAISE EXCEPTION 'Pig ID sequence exhausted for this batch (maximum 999)';
  END IF;
  IF v_batch_number NOT BETWEEN 1 AND 999 THEN
    RAISE EXCEPTION 'Cannot assign Pig ID: invalid batch sequence';
  END IF;

  v_identifier := format('PIG-%s-%s', lpad(v_batch_number::text, 3, '0'), lpad(v_pig_number::text, 3, '0'));
  NEW.pig_identifier_scope_owner_id := v_scope_owner_id;
  NEW.pig_number := v_pig_number;
  NEW.pig_identifier := v_identifier;

  INSERT INTO public.pig_identifier_registry (
    scope_owner_id, pig_identifier, pig_uuid, batch_id, batch_number, pig_number
  ) VALUES (
    v_scope_owner_id, v_identifier, NEW.id, NEW.batch_id, v_batch_number, v_pig_number
  );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.assign_pig_id_batch_number() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.assign_pig_identifier() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS pig_batches_assign_id_number ON public.pig_batches;
CREATE TRIGGER pig_batches_assign_id_number
  BEFORE INSERT OR UPDATE OF owner_id, pig_id_batch_number ON public.pig_batches
  FOR EACH ROW EXECUTE FUNCTION public.assign_pig_id_batch_number();
DROP TRIGGER IF EXISTS pigs_assign_identifier ON public.pigs;
CREATE TRIGGER pigs_assign_identifier
  BEFORE INSERT OR UPDATE OF id, batch_id, owner_id, pig_number, pig_identifier, pig_identifier_scope_owner_id ON public.pigs
  FOR EACH ROW EXECUTE FUNCTION public.assign_pig_identifier();

-- Return database-generated IDs in the same transaction as batch creation.
CREATE OR REPLACE FUNCTION public.create_batch_with_pigs(p_owner_id uuid, p_batch jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    new_batch public.pig_batches%ROWTYPE;
    pig_total integer := (p_batch->>'pig_count')::integer;
BEGIN
    IF p_owner_id IS NULL OR pig_total IS NULL OR pig_total < 0 OR pig_total > 999 THEN
        RAISE EXCEPTION 'Invalid owner or pig count (Pig ID format supports 0 to 999 pigs per batch)';
    END IF;

    INSERT INTO public.pig_batches (
        owner_id, batch_code, pig_count, breed, start_weight, current_weight,
        sale_price_per_kg, age_on_acquisition, date_acquired, status
    )
    VALUES (
        p_owner_id, p_batch->>'batch_code', pig_total, p_batch->>'breed',
        (p_batch->>'start_weight')::numeric, (p_batch->>'current_weight')::numeric,
        (p_batch->>'sale_price_per_kg')::numeric,
        COALESCE((p_batch->>'age_on_acquisition')::integer, 0),
        (p_batch->>'date_acquired')::date, COALESCE(p_batch->>'status', 'Active')
    )
    RETURNING * INTO new_batch;

    INSERT INTO public.pigs (batch_id, owner_id, weight, health_status, notes)
    SELECT new_batch.id, p_owner_id, COALESCE(new_batch.current_weight, 0),
           'Healthy', 'Auto-generated on batch creation'
    FROM generate_series(1, pig_total);

    RETURN to_jsonb(new_batch) || jsonb_build_object(
      'pig_identifiers', COALESCE((
        SELECT jsonb_agg(p.pig_identifier ORDER BY p.pig_number)
        FROM public.pigs p
        WHERE p.batch_id = new_batch.id AND p.owner_id = p_owner_id
      ), '[]'::jsonb)
    );
END;
$$;
REVOKE ALL ON FUNCTION public.create_batch_with_pigs(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_batch_with_pigs(uuid, jsonb) TO service_role;

COMMENT ON COLUMN public.pig_batches.pig_id_batch_number IS
  'Stable per-owner batch sequence used in standardized Pig IDs; never reassigned.';
COMMENT ON COLUMN public.pigs.pig_identifier IS
  'Database-generated display ID in PIG-BBB-NNN format; UUID id remains the primary key.';
COMMENT ON TABLE public.pig_identifier_registry IS
  'Permanent owner-scoped Pig ID allocation history; rows intentionally outlive pig and batch deletion.';

NOTIFY pgrst, 'reload schema';
COMMIT;
