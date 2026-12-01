import { createHash, randomUUID } from 'node:crypto';

export const AI_ANALYSIS_TTL_MS = 24 * 60 * 60 * 1000;
export const AI_ANALYSIS_LOCK_LEASE_MS = 120_000;
const DEFAULT_LOCK_WAIT_MS = 45_000;
const DEFAULT_RETRIES = 1;
const MAX_GEMINI_RETRIES = 1;
const MAX_RETRY_DELAY_MS = 30_000;
// Extra headroom for count/usage metadata differences; this is an app-side heuristic, not a Google quota guarantee.
const GEMINI_TOKEN_COUNT_SAFETY_MARGIN = 256;

const MODEL_BUDGETS = Object.freeze({
  'gemini-3.8-flash': Object.freeze({ rpm: 5, daily: 20 }),
  'gemini-3.6-flash': Object.freeze({ rpm: 4, daily: 16 }),
  'gemini-3.5-flash-lite': Object.freeze({ rpm: 12, daily: 400 }),
  'gemma-4-26b-a4b-it': Object.freeze({ rpm: 4, daily: 16, tpm: 16_000, maxInputTokens: 16_000, maxOutputTokens: 4096 }),
  'gemma-4-31b-it': Object.freeze({ rpm: 30, daily: 14_400, tpm: 16_000, maxInputTokens: 16_000, maxOutputTokens: 32_768 }),
});
const SAFE_MESSAGES = Object.freeze({
  quota_rpm: 'AI provider reports that the request rate limit was reached. Wait before trying again.',
  quota_daily: 'AI provider reports that the daily request limit was reached for the configured project.',
  quota_tpm: 'AI provider reports that the input-token rate limit was reached. Wait before trying again.',
  app_quota_rpm: 'PrepAPig reached its own Gemini per-minute safety limit. Wait briefly before trying again.',
  app_quota_daily: 'PrepAPig reached its own Gemini daily safety limit for the current Google project day.',
  app_quota_tpm: 'PrepAPig reached its own Gemini per-minute input-token safety limit.',
  quota_unknown: 'AI provider quota is exhausted or unavailable. No automatic retry was made.',
  authentication: 'Gemini authentication failed. Check the backend API key configuration.',
  permission: 'The configured Gemini project or model does not have permission for this request.',
  network: 'Gemini could not be reached. Check the backend network and provider status.',
  provider_error: 'An AI provider rejected the request. Check the sanitized backend error log.',
  invalid_json: 'The AI provider returned invalid or incomplete JSON.',
  empty_response: 'The AI provider returned an empty response.',
  schema_validation: 'The AI provider response did not match the required analysis fields.',
  timeout: 'AI analysis timed out. Try again later.',
  cancelled: 'AI analysis was cancelled.',
  budget_unavailable: 'AI usage controls are temporarily unavailable; no Gemini request was sent.',
  request_in_progress: 'An identical AI analysis is already being generated. Try again shortly.',
});

const AI_ERROR_HTTP_STATUS = Object.freeze({
  quota_rpm: 429,
  quota_daily: 429,
  quota_tpm: 429,
  quota_unknown: 429,
  app_quota_rpm: 429,
  app_quota_daily: 429,
  app_quota_tpm: 429,
  authentication: 401,
  permission: 403,
  invalid_request: 502,
  provider_not_found: 502,
  budget_unavailable: 503,
  not_configured: 503,
  fallback_unavailable: 503,
  timeout: 504,
  cancelled: 499,
});

export const getAiErrorHttpStatus = (category, fallback = 502) => AI_ERROR_HTTP_STATUS[category] ?? fallback;

const canonicalize = (value) => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
};
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const hashValue = (value) => sha256(JSON.stringify(canonicalize(value)));
const safeLog = (logger, level, event) => {
  try { logger?.[level]?.(JSON.stringify(event)); } catch { /* Logging must not change provider behavior. */ }
};

export class AiGovernanceError extends Error {
  constructor(category, { providerStatus = null, retryAfterSeconds = null, requestId = null } = {}) {
    super(SAFE_MESSAGES[category] || SAFE_MESSAGES.provider_error);
    this.name = 'AiGovernanceError';
    this.category = category;
    this.providerStatus = providerStatus;
    this.retryAfterSeconds = retryAfterSeconds;
    this.requestId = requestId;
  }
}

export const getGeminiModelBudget = (model, environment = process.env) => {
  const normalized = String(model || '').trim().toLowerCase();
  const configuredModel = normalized.startsWith('gemma-4-31b')
    ? 'gemma-4-31b-it'
    : Object.keys(MODEL_BUDGETS).find((name) => normalized.startsWith(name));
  const modelBudget = MODEL_BUDGETS[configuredModel] || MODEL_BUDGETS['gemini-3.6-flash'];
  // Unknown models use the smallest configured budget; never guess a higher quota.
  if (!configuredModel) return { ...modelBudget };

  const envPrefix = {
    'gemini-3.8-flash': 'GEMINI_38_FLASH',
    'gemini-3.6-flash': 'GEMINI_36_FLASH',
    'gemini-3.5-flash-lite': 'GEMINI_35_FLASH_LITE',
    'gemma-4-31b-it': 'GEMINI_GEMMA_4_31B',
    'gemma-4-26b-a4b-it': 'GEMINI_GEMMA_4_26B',
  }[configuredModel];
  const readLimit = (suffix, fallback) => {
    const raw = String(environment?.[`${envPrefix}_${suffix}_LIMIT`] || '').trim();
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
  };
  const readValue = (suffix, fallback) => {
    const raw = String(environment?.[`${envPrefix}_${suffix}`] || '').trim();
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
  };
  const budget = {
    rpm: readLimit('RPM', modelBudget.rpm),
    daily: readLimit(configuredModel.startsWith('gemma-4-') ? 'RPD' : 'DAILY', modelBudget.daily),
  };
  if (modelBudget.tpm) {
    budget.tpm = readLimit('TPM', modelBudget.tpm);
    budget.maxInputTokens = Math.min(readValue('MAX_INPUT_TOKENS', modelBudget.maxInputTokens), budget.tpm);
    budget.maxOutputTokens = Math.min(readValue('MAX_OUTPUT_TOKENS', modelBudget.maxOutputTokens), modelBudget.maxOutputTokens);
  }
  return budget;
};

const prepareGeminiRequestBody = (body, model, budget) => {
  const is26b = String(model || '').toLowerCase().startsWith('gemma-4-26b');
  if (!is26b && !String(model || '').toLowerCase().startsWith('gemma-4-31b')) return body;
  const generation = body?.generationConfig || body?.generation_config || {};
  const existingMax = Number(generation.maxOutputTokens ?? generation.max_output_tokens);
  const maxOutputTokens = Number.isSafeInteger(existingMax) && existingMax > 0
    ? Math.min(existingMax, budget.maxOutputTokens)
    : budget.maxOutputTokens;
  const generationConfig = { ...generation, maxOutputTokens };
  delete generationConfig.max_output_tokens;
  if (is26b) {
    // Use prompt-based JSON for this model; retain downstream validation.
    delete generationConfig.responseJsonSchema;
    delete generationConfig.response_json_schema;
    delete generationConfig.responseMimeType;
    delete generationConfig.response_mime_type;
    delete generationConfig.thinkingConfig;
    delete generationConfig.thinking_config;
  }
  const requestBody = { ...body, generationConfig };
  delete requestBody.generation_config;
  return requestBody;
};

const errorText = (payload) => {
  const error = payload?.error || {};
  const details = Array.isArray(error.details) ? error.details : [];
  return [error.status, error.message, error.code, ...details.flatMap((item) => [
    item?.quotaId, item?.quotaMetric, ...Object.values(item?.quotaDimensions || {}), item?.reason, item?.message, item?.retryDelay,
  ])]
    .filter(Boolean).join(' ').toLowerCase();
};

const parseRetryDelay = (value) => {
  if (value == null) return null;
  const seconds = Number.parseFloat(String(value).replace(/s$/i, ''));
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
};

const isUnsupportedStructuredOutput = (payload) => {
  const error = payload?.error || {};
  const details = Array.isArray(error.details) ? error.details : [];
  const text = [error.status, error.message, error.code, ...details.map((detail) => detail?.message)]
    .filter(Boolean).join(' ').toLowerCase();
  return /unsupported|not supported|unrecognized|unknown field|invalid argument/.test(text)
    && /response.?json.?schema|response.?mime.?type|structured.?output|json.?mode/.test(text);
};

const makeGeminiEndpoint = (baseUrl, model) => {
  let url;
  try { url = new URL(String(baseUrl || 'https://generativelanguage.googleapis.com/v1beta')); } catch {
    throw new AiGovernanceError('not_configured');
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (url.origin !== 'https://generativelanguage.googleapis.com' || path !== '/v1beta'
    || url.username || url.password || url.search || url.hash) {
    throw new AiGovernanceError('not_configured');
  }
  return `${url.origin}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
};

const getStructuredOutputSchema = (requestBody) => {
  const generation = requestBody?.generationConfig || requestBody?.generation_config || {};
  return generation.responseJsonSchema
    || generation.response_json_schema
    || generation.responseSchema
    || generation.response_schema
    || generation.responseFormat?.text?.schema
    || generation.response_format?.text?.schema
    || null;
};

const countGeminiInputTokens = async ({ endpoint, model, apiKey, requestBody, fetchImpl, timeoutMs, signal }) => {
  const countEndpoint = endpoint.replace(/:generateContent$/i, ':countTokens');
  const countRequest = {
    generateContentRequest: { ...requestBody, model: `models/${model}` },
  };
  const schema = getStructuredOutputSchema(requestBody);
  // Count response-schema bytes separately because countTokens may omit schema tokens.
  const schemaOverhead = schema ? Buffer.byteLength(JSON.stringify(schema), 'utf8') : 0;
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(signal.reason);
  if (signal?.aborted) controller.abort(signal.reason);
  else signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timeout = setTimeout(() => controller.abort(new DOMException('Gemini token count timed out', 'TimeoutError')), timeoutMs);
  try {
    const response = await fetchImpl(countEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(countRequest),
      signal: controller.signal,
    });
    if (!response.ok) throw new AiGovernanceError('budget_unavailable');
    const payload = await response.json().catch(() => null);
    const totalTokens = Number(payload?.totalTokens);
    if (!Number.isSafeInteger(totalTokens) || totalTokens < 0) throw new AiGovernanceError('budget_unavailable');
    const reservedTokens = totalTokens + schemaOverhead + GEMINI_TOKEN_COUNT_SAFETY_MARGIN;
    if (!Number.isSafeInteger(reservedTokens)) throw new AiGovernanceError('budget_unavailable');
    return Math.max(1, reservedTokens);
  } catch (error) {
    if (error instanceof AiGovernanceError) throw error;
    if (signal?.aborted) throw new AiGovernanceError('cancelled');
    if (controller.signal.aborted) throw new AiGovernanceError('timeout');
    throw new AiGovernanceError('budget_unavailable');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abortFromCaller);
  }
};

export const classifyGeminiFailure = ({ status = null, payload = null, error = null, retryAfter = null } = {}) => {
  const text = errorText(payload) || String(error?.message || '').toLowerCase();
  let category = 'provider_error';
  if (error?.name === 'TimeoutError') category = 'timeout';
  else if (error?.name === 'AbortError') category = 'cancelled';
  else if (status === 429 || /resource_exhausted/.test(text)) {
    if (/tokens?.{0,20}per.?minute|per.?minute.{0,20}tokens?|input.?token|\btpm\b/.test(text)) category = 'quota_tpm';
    else if (/per.?day|daily|requests?.{0,12}per.?day|\brpd\b/.test(text)) category = 'quota_daily';
    else if (/per.?minute|requests?.{0,12}per.?minute|\brpm\b/.test(text)) category = 'quota_rpm';
    else category = 'quota_unknown';
  } else if (status === 401 || /unauthenticated|api.?key.{0,16}(invalid|not valid)|invalid.{0,16}api.?key/.test(text)) {
    category = 'authentication';
  } else if (status === 403 || /permission_denied|permission.{0,16}(denied|not granted)/.test(text)) {
    category = 'permission';
  } else if (!status || status >= 500 || error instanceof TypeError) {
    category = 'network';
  }
  const retrySeconds = parseRetryDelay(retryAfter)
    ?? parseRetryDelay(payload?.error?.details?.find?.((detail) => detail?.retryDelay)?.retryDelay);
  return {
    category,
    retryable: ['quota_rpm', 'timeout', 'network'].includes(category) || status === 503,
    providerStatus: status || null,
    retryAfterSeconds: retrySeconds,
    message: SAFE_MESSAGES[category] || SAFE_MESSAGES.provider_error,
  };
};

let defaultSupabasePromise;
const getDefaultStorage = async () => {
  const { default: supabase } = await import('../config/supabase.js');
  return createSupabaseAiStorage(supabase);
};

export const createSupabaseAiStorage = (supabase) => ({
  async getAnalysisCache(cacheKey) {
    const { data, error } = await supabase.from('ai_analysis_cache')
      .select('cache_key,owner_id,feature,model,source_hash,response_json,generated_at,expires_at')
      .eq('cache_key', cacheKey).maybeSingle();
    if (error) throw new AiGovernanceError('budget_unavailable');
    return data ? {
      cacheKey: data.cache_key,
      ownerId: data.owner_id,
      feature: data.feature,
      model: data.model,
      sourceHash: data.source_hash,
      response: data.response_json,
      generatedAt: data.generated_at,
      expiresAt: data.expires_at,
    } : null;
  },
  async saveAnalysisCache(record) {
    // Successful writes opportunistically purge records that are no longer
    // eligible for reuse; expired same-input records remain available as a
    // temporary stale fallback until a replacement succeeds.
    await supabase.from('ai_analysis_cache').delete().lt('expires_at', new Date().toISOString()).catch(() => {});
    const { error } = await supabase.from('ai_analysis_cache').upsert({
      cache_key: record.cacheKey,
      owner_id: record.ownerId,
      feature: record.feature,
      model: record.model,
      source_hash: record.sourceHash,
      response_json: record.response,
      generated_at: record.generatedAt,
      expires_at: record.expiresAt,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'cache_key' });
    if (error) throw new AiGovernanceError('budget_unavailable');
  },
  async claimAnalysis(cacheKey, lockToken, leaseMs) {
    const { data, error } = await supabase.rpc('claim_ai_analysis_lock', {
      p_cache_key: cacheKey,
      p_lock_token: lockToken,
      p_lease_seconds: Math.ceil(leaseMs / 1000),
    });
    if (error) throw new AiGovernanceError('budget_unavailable');
    return data === true || data === 'true';
  },
  async releaseAnalysis(cacheKey, lockToken) {
    const { error } = await supabase.rpc('release_ai_analysis_lock', {
      p_cache_key: cacheKey,
      p_lock_token: lockToken,
    });
    if (error) throw new AiGovernanceError('budget_unavailable');
  },
  async reserveGeminiRequest(model, feature, budget, requestId, _now, inputTokens = 0) {
    const { data, error } = await supabase.rpc('reserve_gemini_api_request', {
      p_model: model,
      p_feature: feature,
      p_rpm_limit: budget.rpm,
      p_daily_limit: budget.daily,
      p_tpm_limit: budget.tpm || null,
      p_input_tokens: inputTokens,
      p_request_id: requestId,
    });
    if (error) throw new AiGovernanceError('budget_unavailable');
    const row = Array.isArray(data) ? data[0] : data;
    return row ? {
      allowed: row.allowed === true,
      usageId: row.usage_id,
      category: row.error_category || null,
      retryAfterSeconds: row.retry_after_seconds == null ? null : Number(row.retry_after_seconds),
      minuteCount: row.minute_count == null ? null : Number(row.minute_count),
      dailyCount: row.daily_count == null ? null : Number(row.daily_count),
    } : { allowed: false, category: 'budget_unavailable' };
  },
  async finishGeminiRequest(usageId, result) {
    const update = {
      status: result.status,
      provider_status: result.providerStatus,
      error_category: result.errorCategory,
      duration_ms: result.durationMs,
      completed_at: new Date().toISOString(),
    };
    if (Number.isSafeInteger(result.inputTokens) && result.inputTokens >= 0) update.input_tokens = result.inputTokens;
    const { error } = await supabase.from('gemini_api_usage').update(update).eq('id', usageId);
    if (error) throw new AiGovernanceError('budget_unavailable');
  },
});

export const createAiGovernanceService = ({
  storage,
  environment = process.env,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
  logger = console,
  lockWaitMs = DEFAULT_LOCK_WAIT_MS,
} = {}) => {
  let storagePromise;
  const resolveStorage = async () => {
    if (storage) return storage;
    if (!storagePromise) {
      if (!defaultSupabasePromise) defaultSupabasePromise = getDefaultStorage();
      storagePromise = defaultSupabasePromise;
    }
    return storagePromise;
  };
  const inFlight = new Map();

  const decorate = (response, state, record, error = null, extra = {}) => ({
    ...response,
    generatedAt: record.generatedAt,
    cacheMetadata: {
      state,
      generatedAt: record.generatedAt,
      expiresAt: record.expiresAt,
      error: error ? { category: error.category || 'provider_error', message: SAFE_MESSAGES[error.category] || SAFE_MESSAGES.provider_error } : null,
      ...extra,
    },
  });

  const readFresh = async (store, cacheKey, sourceHash) => {
    const record = await store.getAnalysisCache(cacheKey);
    if (!record || record.sourceHash !== sourceHash) return { record: null, fresh: false };
    return { record, fresh: Date.parse(record.expiresAt) > now() };
  };

  const waitForClaim = async (store, cacheKey, sourceHash, lockToken) => {
    const deadline = now() + lockWaitMs;
    do {
      const cached = await readFresh(store, cacheKey, sourceHash);
      if (cached.fresh) return { cached: cached.record };
      if (await store.claimAnalysis(cacheKey, lockToken, AI_ANALYSIS_LOCK_LEASE_MS, now())) return { claimed: true };
      await sleep(Math.min(500, Math.max(1, deadline - now())));
    } while (now() < deadline);
    return { claimed: false };
  };

  const runAnalysis = async ({ ownerId, feature, model, cacheScope, sourceData, promptVersion = 'v1', generate }) => {
    if (!ownerId || !feature || !model || cacheScope === undefined || typeof generate !== 'function') {
      throw new TypeError('ownerId, feature, model, cacheScope, and generate are required for cached AI analysis');
    }
    const sourceHash = hashValue({ promptVersion, sourceData });
    // Input fingerprints are part of the persisted key, so changed data never waits on
    // or returns an analysis generated from an older snapshot of the same scope.
    const cacheKey = sha256(JSON.stringify([String(ownerId), String(feature), String(model), String(cacheScope), sourceHash]));
    const inFlightKey = cacheKey;
    if (inFlight.has(inFlightKey)) return inFlight.get(inFlightKey);

    const operation = (async () => {
      const store = await resolveStorage();
      const cached = await store.getAnalysisCache(cacheKey);
      const matchingCache = cached?.sourceHash === sourceHash ? cached : null;
      if (matchingCache && Date.parse(matchingCache.expiresAt) > now()) return decorate(matchingCache.response, 'hit', matchingCache);

      const lockToken = randomUUID();
      let claimed = await store.claimAnalysis(cacheKey, lockToken, AI_ANALYSIS_LOCK_LEASE_MS, now());
      if (!claimed) {
        const waited = await waitForClaim(store, cacheKey, sourceHash, lockToken);
        if (waited.cached) return decorate(waited.cached.response, 'hit', waited.cached);
        claimed = waited.claimed === true;
      }
      if (!claimed) {
        if (matchingCache) return decorate(matchingCache.response, 'stale', matchingCache, null, { refreshPending: true });
        throw new AiGovernanceError('request_in_progress');
      }

      try {
        const response = await generate();
        const generatedAt = response?.generatedAt || new Date(now()).toISOString();
        const record = {
          cacheKey,
          ownerId: String(ownerId),
          feature: String(feature),
          model: String(model),
          sourceHash,
          response,
          generatedAt,
          expiresAt: new Date(now() + AI_ANALYSIS_TTL_MS).toISOString(),
        };
        try {
          await store.saveAnalysisCache(record);
          return decorate(response, 'generated', record);
        } catch {
          safeLog(logger, 'error', { event: 'ai_analysis_cache_write_failed', feature, model, cacheKey });
          return decorate(response, 'generated-unpersisted', record);
        }
      } catch (error) {
        if (matchingCache) return decorate(matchingCache.response, 'stale-fallback', matchingCache, error);
        throw error;
      } finally {
        await store.releaseAnalysis(cacheKey, lockToken).catch(() => {});
      }
    })();
    inFlight.set(inFlightKey, operation);
    try { return await operation; } finally {
      if (inFlight.get(inFlightKey) === operation) inFlight.delete(inFlightKey);
    }
  };

  const requestGemini = async ({ model, baseUrl = 'https://generativelanguage.googleapis.com/v1beta', feature, apiKey, body, fetchImpl = fetch, maxRetries = DEFAULT_RETRIES, timeoutMs = 30000, retryBaseDelayMs = 1000, signal, storage: requestStorage, validateResponse }) => {
    const endpoint = makeGeminiEndpoint(baseUrl, model);
    const store = requestStorage || await resolveStorage();
    const baseRetryDelayMs = Number.isFinite(Number(retryBaseDelayMs)) && Number(retryBaseDelayMs) > 0
      ? Math.min(MAX_RETRY_DELAY_MS, Number(retryBaseDelayMs))
      : 1000;
    const budget = getGeminiModelBudget(model, environment);
    const retryLimit = Number.isSafeInteger(Number(maxRetries))
      ? Math.min(MAX_GEMINI_RETRIES, Math.max(0, Number(maxRetries)))
      : DEFAULT_RETRIES;
    let structuredOutputDowngraded = false;
    let requestBody = prepareGeminiRequestBody(body, model, budget);
    const tokenCountCache = new Map();
    let maxAttempts = 1 + retryLimit;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (signal?.aborted) throw new AiGovernanceError('cancelled');
      let inputTokens = 0;
      if (budget.tpm) {
        const bodyKey = JSON.stringify(requestBody);
        if (!tokenCountCache.has(bodyKey)) {
          tokenCountCache.set(bodyKey, countGeminiInputTokens({ endpoint, model, apiKey, requestBody, fetchImpl, timeoutMs: Math.min(5_000, timeoutMs), signal }));
        }
        try {
          inputTokens = await tokenCountCache.get(bodyKey);
        } catch (error) {
          safeLog(logger, 'warn', { event: 'gemini_token_count_failed', feature, model, category: error.category || 'budget_unavailable' });
          throw error;
        }
        if (budget.maxInputTokens && inputTokens > budget.maxInputTokens) {
          throw new AiGovernanceError('app_quota_tpm');
        }
      }
      const requestId = randomUUID();
      let reservation;
      try {
        reservation = await store.reserveGeminiRequest(model, feature, budget, requestId, now(), inputTokens);
      } catch {
        safeLog(logger, 'error', { event: 'gemini_usage_control_unavailable', feature, model, requestId });
        throw new AiGovernanceError('budget_unavailable', { requestId });
      }
      if (!reservation?.allowed) {
        const category = {
          quota_rpm: 'app_quota_rpm',
          quota_daily: 'app_quota_daily',
          quota_tpm: 'app_quota_tpm',
          quota_unknown: 'quota_unknown',
          budget_unavailable: 'budget_unavailable',
        }[reservation?.category] || 'budget_unavailable';
        safeLog(logger, 'warn', { event: 'gemini_request_blocked', feature, model, requestId, category, minuteCount: reservation?.minuteCount ?? null, dailyCount: reservation?.dailyCount ?? null });
        throw new AiGovernanceError(category, { requestId, retryAfterSeconds: reservation?.retryAfterSeconds });
      }

      const startedAt = now();
      safeLog(logger, 'info', { event: 'gemini_request_started', feature, model, requestId, attempt: attempt + 1, minuteCount: reservation.minuteCount ?? null, dailyCount: reservation.dailyCount ?? null, reservedInputTokens: inputTokens });
      let status = null;
      const controller = new AbortController();
      const abortFromCaller = () => controller.abort(signal.reason);
      if (signal?.aborted) controller.abort(signal.reason);
      else signal?.addEventListener('abort', abortFromCaller, { once: true });
      const timeout = setTimeout(() => controller.abort(new DOMException('Gemini request timed out', 'TimeoutError')), timeoutMs);
      try {
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
        status = response.status;
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          const failure = classifyGeminiFailure({ status: response.status, payload, retryAfter: response.headers?.get?.('retry-after') });
          await store.finishGeminiRequest(reservation.usageId, {
            status: 'failed', providerStatus: response.status, errorCategory: failure.category, durationMs: now() - startedAt,
            inputTokens: payload?.usageMetadata?.promptTokenCount,
          }).catch(() => {});
          safeLog(logger, 'warn', { event: 'gemini_request_failed', feature, model, requestId, attempt: attempt + 1, providerStatus: response.status, providerErrorStatus: /^[A-Z_]{1,60}$/.test(payload?.error?.status || '') ? payload.error.status : null, providerErrorCode: Number.isInteger(payload?.error?.code) ? payload.error.code : null, retryAfterSeconds: failure.retryAfterSeconds ?? null, category: failure.category, durationMs: now() - startedAt });
          const generation = requestBody?.generationConfig || requestBody?.generation_config;
          if (response.status === 400 && !structuredOutputDowngraded && generation && isUnsupportedStructuredOutput(payload)) {
            const downgradedGeneration = { ...generation };
            delete downgradedGeneration.responseJsonSchema;
            delete downgradedGeneration.response_json_schema;
            delete downgradedGeneration.responseMimeType;
            delete downgradedGeneration.response_mime_type;
            requestBody = { ...requestBody, generationConfig: downgradedGeneration };
            delete requestBody.generation_config;
            structuredOutputDowngraded = true;
            if (attempt + 1 >= maxAttempts) maxAttempts = attempt + 2;
            safeLog(logger, 'warn', { event: 'gemini_structured_output_downgraded', feature, model, requestId, providerStatus: response.status, validationRequired: typeof validateResponse === 'function' });
            continue;
          }
          if (failure.retryable && attempt + 1 < maxAttempts) {
            const providerDelayMs = failure.category === 'quota_rpm' ? (failure.retryAfterSeconds || 0) * 1000 : 0;
            if (providerDelayMs > MAX_RETRY_DELAY_MS) {
              throw new AiGovernanceError('quota_rpm', { providerStatus: response.status, retryAfterSeconds: failure.retryAfterSeconds, requestId });
            }
            const exponentialMs = Math.min(baseRetryDelayMs * (2 ** attempt), MAX_RETRY_DELAY_MS);
            const jitteredMs = Math.min(MAX_RETRY_DELAY_MS, Math.round(exponentialMs * (0.9 + random() * 0.2)));
            await sleep(Math.max(providerDelayMs, jitteredMs));
            continue;
          }
          throw new AiGovernanceError(failure.category, { providerStatus: response.status, retryAfterSeconds: failure.retryAfterSeconds, requestId });
        }
        if (typeof validateResponse === 'function') {
          const text = payload?.candidates?.[0]?.content?.parts?.filter(part => part?.thought !== true).map((part) => part?.text || '').join('').trim() || '';
          let structured = null;
          try { structured = JSON.parse(text); } catch { /* Invalid JSON is a structured-response failure. */ }
          let isValid = false;
          try { isValid = Boolean(structured && validateResponse(structured)); } catch { isValid = false; }
          if (!isValid) {
            const validationCategory = !text ? 'empty_response' : !structured ? 'invalid_json' : 'schema_validation';
            await store.finishGeminiRequest(reservation.usageId, {
              status: 'failed', providerStatus: status, errorCategory: validationCategory, durationMs: now() - startedAt,
              inputTokens: payload?.usageMetadata?.promptTokenCount,
            }).catch(() => {});
            let validationIssues = [];
            try { if (structured && typeof validateResponse.diagnose === 'function') validationIssues = validateResponse.diagnose(structured); } catch { validationIssues = ['diagnostic_failed']; }
            safeLog(logger, 'warn', { validationIssues, event: 'gemini_response_invalid', feature, model, requestId, attempt: attempt + 1, providerStatus: status, category: validationCategory, validationResult: false, durationMs: now() - startedAt });
            if (attempt + 1 < maxAttempts) {
              const exponentialMs = Math.min(baseRetryDelayMs * (2 ** attempt), MAX_RETRY_DELAY_MS);
              const jitteredMs = Math.min(MAX_RETRY_DELAY_MS, Math.round(exponentialMs * (0.9 + random() * 0.2)));
              await sleep(jitteredMs);
              continue;
            }
            throw new AiGovernanceError(validationCategory, { providerStatus: status, requestId });
          }
        }
        await store.finishGeminiRequest(reservation.usageId, { status: 'success', providerStatus: status, errorCategory: null, durationMs: now() - startedAt, inputTokens: payload?.usageMetadata?.promptTokenCount }).catch(() => {});
        safeLog(logger, 'info', { event: 'gemini_request_succeeded', feature, model, requestId, attempt: attempt + 1, durationMs: now() - startedAt, validationResult: true, promptTokens: payload?.usageMetadata?.promptTokenCount ?? null, outputTokens: payload?.usageMetadata?.candidatesTokenCount ?? null });
        return { payload, requestId };
      } catch (error) {
        if (error instanceof AiGovernanceError) throw error;
        const observedError = controller.signal.aborted ? controller.signal.reason || error : error;
        const failure = signal?.aborted
          ? { category: 'cancelled', retryable: false }
          : classifyGeminiFailure({ status, error: observedError });
        await store.finishGeminiRequest(reservation.usageId, {
          status: 'failed', providerStatus: status, errorCategory: failure.category, durationMs: now() - startedAt,
          inputTokens: null,
        }).catch(() => {});
        safeLog(logger, 'warn', { event: 'gemini_request_failed', feature, model, requestId, attempt: attempt + 1, providerStatus: status, category: failure.category, durationMs: now() - startedAt });
        if (failure.retryable && attempt + 1 < maxAttempts && !signal?.aborted) {
          const exponentialMs = Math.min(baseRetryDelayMs * (2 ** attempt), MAX_RETRY_DELAY_MS);
          const jitteredMs = Math.min(MAX_RETRY_DELAY_MS, Math.round(exponentialMs * (0.9 + random() * 0.2)));
          await sleep(jitteredMs);
          continue;
        }
        throw new AiGovernanceError(failure.category, { providerStatus: status, requestId });
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abortFromCaller);
      }
    }
    throw new AiGovernanceError('quota_rpm');
  };

  return { runAnalysis, requestGemini };
};

export const aiGovernance = createAiGovernanceService();
export const runCachedAiAnalysis = (options) => aiGovernance.runAnalysis(options);
export const requestGeminiApi = (options) => aiGovernance.requestGemini(options);
