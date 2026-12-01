ALTER TABLE public.gemini_api_usage
    ADD COLUMN IF NOT EXISTS input_tokens INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.gemini_api_usage
    DROP CONSTRAINT IF EXISTS gemini_api_usage_input_tokens_check;
ALTER TABLE public.gemini_api_usage
    ADD CONSTRAINT gemini_api_usage_input_tokens_check CHECK (input_tokens >= 0);

DROP FUNCTION IF EXISTS public.reserve_gemini_api_request(TEXT, TEXT, INTEGER, INTEGER, UUID);

CREATE OR REPLACE FUNCTION public.reserve_gemini_api_request(
    p_model TEXT,
    p_feature TEXT,
    p_rpm_limit INTEGER,
    p_daily_limit INTEGER,
    p_tpm_limit INTEGER,
    p_input_tokens INTEGER,
    p_request_id UUID
) RETURNS TABLE (
    allowed BOOLEAN,
    usage_id BIGINT,
    error_category TEXT,
    retry_after_seconds INTEGER,
    minute_count BIGINT,
    daily_count BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    request_now TIMESTAMPTZ := NOW();
    project_day_start TIMESTAMPTZ;
    next_reset TIMESTAMPTZ;
    recent_minute BIGINT;
    recent_day BIGINT;
    recent_tokens BIGINT;
    required_expiring_tokens BIGINT;
    inserted_id BIGINT;
BEGIN
    IF p_model IS NULL OR BTRIM(p_model) = ''
       OR p_feature IS NULL OR BTRIM(p_feature) = '' OR p_request_id IS NULL
       OR p_rpm_limit IS NULL OR p_rpm_limit < 1
       OR p_daily_limit IS NULL OR p_daily_limit < 1
       OR (p_tpm_limit IS NOT NULL AND p_tpm_limit < 1)
       OR (LOWER(p_model) LIKE 'gemma-4-31b%' AND p_tpm_limit IS NULL)
       OR p_input_tokens IS NULL OR p_input_tokens < 0 THEN
        RETURN QUERY SELECT FALSE, NULL::BIGINT, 'budget_unavailable', NULL::INTEGER, 0::BIGINT, 0::BIGINT;
        RETURN;
    END IF;

    project_day_start := date_trunc('day', request_now AT TIME ZONE 'America/Los_Angeles')
        AT TIME ZONE 'America/Los_Angeles';
    PERFORM pg_advisory_xact_lock(hashtextextended('gemini:' || p_model, 0));

    SELECT COUNT(*) INTO recent_minute
      FROM public.gemini_api_usage
     WHERE model = p_model AND started_at > request_now - INTERVAL '1 minute';
    SELECT COUNT(*) INTO recent_day
      FROM public.gemini_api_usage
     WHERE model = p_model AND started_at >= project_day_start;
    SELECT COALESCE(SUM(input_tokens), 0) INTO recent_tokens
      FROM public.gemini_api_usage
     WHERE model = p_model AND started_at > request_now - INTERVAL '1 minute';

    IF p_tpm_limit IS NOT NULL AND p_input_tokens > p_tpm_limit THEN
        RETURN QUERY SELECT FALSE, NULL::BIGINT, 'quota_tpm', NULL::INTEGER, recent_minute, recent_day;
        RETURN;
    END IF;
    IF recent_day >= p_daily_limit THEN
        next_reset := (date_trunc('day', request_now AT TIME ZONE 'America/Los_Angeles') + INTERVAL '1 day')
            AT TIME ZONE 'America/Los_Angeles';
        RETURN QUERY SELECT FALSE, NULL::BIGINT, 'quota_daily',
            GREATEST(1, CEIL(EXTRACT(EPOCH FROM (next_reset - request_now)))::INTEGER), recent_minute, recent_day;
        RETURN;
    END IF;
    IF recent_minute >= p_rpm_limit THEN
        SELECT MIN(started_at) + INTERVAL '1 minute' INTO next_reset
          FROM public.gemini_api_usage
         WHERE model = p_model AND started_at > request_now - INTERVAL '1 minute';
        RETURN QUERY SELECT FALSE, NULL::BIGINT, 'quota_rpm',
            GREATEST(1, CEIL(EXTRACT(EPOCH FROM (next_reset - request_now)))::INTEGER), recent_minute, recent_day;
        RETURN;
    END IF;
    IF p_tpm_limit IS NOT NULL AND recent_tokens + p_input_tokens > p_tpm_limit THEN
        required_expiring_tokens := recent_tokens + p_input_tokens - p_tpm_limit;
        SELECT MIN(started_at) + INTERVAL '1 minute' INTO next_reset
          FROM (
              SELECT started_at, SUM(input_tokens) OVER (ORDER BY started_at) AS expired_tokens
                FROM public.gemini_api_usage
               WHERE model = p_model AND started_at > request_now - INTERVAL '1 minute'
          ) recent_usage
         WHERE expired_tokens >= required_expiring_tokens;
        RETURN QUERY SELECT FALSE, NULL::BIGINT, 'quota_tpm',
            GREATEST(1, CEIL(EXTRACT(EPOCH FROM (COALESCE(next_reset, request_now + INTERVAL '1 minute') - request_now)))::INTEGER), recent_minute, recent_day;
        RETURN;
    END IF;

    INSERT INTO public.gemini_api_usage (request_id, model, feature, status, input_tokens, started_at)
    VALUES (p_request_id, p_model, p_feature, 'started', p_input_tokens, request_now)
    RETURNING id INTO inserted_id;
    RETURN QUERY SELECT TRUE, inserted_id, NULL::TEXT, NULL::INTEGER, recent_minute + 1, recent_day + 1;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_gemini_api_request(TEXT, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_gemini_api_request(TEXT, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, UUID) TO service_role;
