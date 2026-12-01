import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { getGeminiModel } from './geminiModel.js';
import { AiGovernanceError, requestGeminiApi } from './aiGovernanceService.js';

export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_DEFAULT_PRESET = '@preset/prep-a-pig';
export const GEMINI_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 1;
const DEFAULT_RETRY_BASE_DELAY_MS = 400;
const MAX_RETRY_DELAY_MS = 5_000;

const readPositiveInteger = (value, fallback, maximum = Number.MAX_SAFE_INTEGER) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? Math.min(number, maximum) : fallback;
};

const getGeminiApiKey = (environment) => String(
  environment.GEMINI_API_KEY || environment.GOOGLE_API_KEY || environment.GEMINI_KEY || '',
).trim();

export const getAiProviderConfig = (environment = process.env) => {
  const provider = String(environment.AI_PROVIDER || 'openrouter').trim().toLowerCase();
  const fallbackValue = String(environment.AI_FALLBACK_PROVIDER || 'gemini').trim().toLowerCase();
  const fallbackProvider = fallbackValue === 'none' || fallbackValue === 'disabled' ? null
    : fallbackValue === 'gemini' ? 'gemini' : null;
  let geminiBaseUrl = GEMINI_DEFAULT_BASE_URL;
  try {
    const configuredUrl = new URL(String(environment.GEMINI_API_BASE_URL || GEMINI_DEFAULT_BASE_URL).trim());
    if (configuredUrl.origin === 'https://generativelanguage.googleapis.com'
      && ['/v1beta', '/v1beta/'].includes(configuredUrl.pathname)
      && !configuredUrl.username && !configuredUrl.password && !configuredUrl.search && !configuredUrl.hash) {
      geminiBaseUrl = configuredUrl.origin + '/v1beta';
    }
  } catch { /* Keep the fixed Google API endpoint for invalid configuration. */ }
  return {
    provider,
    fallbackProvider,
    openRouterModel: String(environment.OPENROUTER_MODEL || '').trim() || OPENROUTER_DEFAULT_PRESET,
    openRouterBaseUrl: String(environment.OPENROUTER_BASE_URL || '').trim() || OPENROUTER_DEFAULT_BASE_URL,
    geminiModel: getGeminiModel(environment.GEMINI_MODEL),
    geminiBaseUrl,
    hasOpenRouterKey: Boolean(String(environment.OPENROUTER_API_KEY || '').trim()),
    hasGeminiKey: Boolean(getGeminiApiKey(environment)),
  };
};

export const getAiProviderCacheModel = (environment = process.env) => {
  const config = getAiProviderConfig(environment);
  const primary = config.provider === 'openrouter'
    ? `openrouter:${config.openRouterModel}`
    : config.provider === 'gemini' ? `gemini:${config.geminiModel}` : `unsupported:${config.provider}`;
  return config.provider === 'openrouter' && config.fallbackProvider === 'gemini'
    ? `${primary}|fallback=gemini:${config.geminiModel}`
    : primary;
};

const clampRetryAfter = (value) => {
  if (value == null || String(value).trim() === '') return null;
  const text = String(value).trim();
  const numericSeconds = Number(text);
  const seconds = Number.isFinite(numericSeconds)
    ? numericSeconds
    : (Date.parse(text) - Date.now()) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
};

export const classifyOpenRouterFailure = ({ status = null, payload = null, error = null, retryAfter = null } = {}) => {
  const upstream = payload?.error || {};
  const text = [upstream.code, upstream.type, upstream.message, error?.message].filter(Boolean).join(' ').toLowerCase();
  let category = 'provider_error';
  let retryable = false;
  if (status === 400 || status === 422) category = 'invalid_request';
  else if (status === 401 || /invalid api key|unauthorized|authentication/.test(text)) category = 'authentication';
  else if (status === 402) category = 'billing';
  else if (status === 403 || /forbidden|permission denied/.test(text)) category = 'permission';
  else if (status === 404) category = 'provider_not_found';
  else if (status === 429) { category = 'quota_rpm'; retryable = true; }
  else if (status === 408 || error?.name === 'TimeoutError') { category = 'timeout'; retryable = true; }
  else if (error?.name === 'AbortError') category = 'cancelled';
  else if (status != null && status >= 500) { category = 'provider_error'; retryable = true; }
  else if (!status || error instanceof TypeError) { category = 'network'; retryable = true; }
  const retryAfterSeconds = clampRetryAfter(retryAfter);
  return { category, retryable, providerStatus: status || null, retryAfterSeconds };
};

export class AiProviderError extends Error {
  constructor(category, { provider = 'openrouter', model = null, providerStatus = null, retryAfterSeconds = null, requestId = null } = {}) {
    const safeMessage = {
      not_configured: 'AI analysis is not configured on the backend.',
      fallback_unavailable: 'AI analysis is temporarily unavailable from both configured providers. Try again later.',
      invalid_request: 'The AI provider rejected the analysis request format.',
      authentication: 'AI provider authentication failed. Check the backend key configuration.',
      permission: 'AI provider permission denied. Check the configured project and preset access.',
      billing: 'AI provider billing or credit restrictions blocked the request. No retry was made.',
      quota_rpm: 'AI provider request rate limit reached. Wait before trying again.',
      provider_not_found: 'The AI provider endpoint or configured preset was not found.',
      timeout: 'AI analysis timed out. Try again later.',
      cancelled: 'AI analysis was cancelled.',
      empty_response: 'The AI provider returned an empty response.',
      invalid_json: 'The AI provider returned invalid or incomplete JSON.',
      truncated_response: 'The AI provider response was cut off before it was complete.',
      schema_validation: 'The AI provider response did not match the required analysis fields.',
      network: 'AI provider could not be reached. Check the backend network connection.',
      provider_error: 'AI provider returned an invalid or unavailable response.',
    }[category] || 'AI provider returned an invalid or unavailable response.';
    super(safeMessage);
    this.name = 'AiProviderError';
    this.category = category;
    this.provider = provider;
    this.model = model;
    this.providerStatus = providerStatus;
    this.retryAfterSeconds = retryAfterSeconds;
    this.requestId = requestId;
  }
}

const safeLog = (logger, level, event) => {
  try { logger?.[level]?.(JSON.stringify(event)); } catch { /* Logging must not affect provider behavior. */ }
};

const getOpenRouterEndpoint = (baseUrl) => {
  let url;
  try { url = new URL(baseUrl); } catch { throw new AiProviderError('not_configured'); }
  const path = url.pathname.replace(/\/+$/, '');
  if (url.origin !== 'https://openrouter.ai' || url.username || url.password || url.search || url.hash
    || !['/api/v1', '/api/v1/chat/completions'].includes(path)) {
    throw new AiProviderError('not_configured');
  }
  if (path.endsWith('/chat/completions')) return url.toString().replace(/\/$/, '');
  url.pathname = `${path}/chat/completions`;
  return url.toString().replace(/\/$/, '');
};

const geminiContentsToMessages = (body = {}) => {
  const messages = [];
  const systemParts = body.systemInstruction?.parts || body.system_instruction?.parts || [];
  const systemText = systemParts.map((part) => part?.text || '').filter(Boolean).join('\n').trim();
  if (systemText) messages.push({ role: 'system', content: systemText });
  for (const item of body.contents || []) {
    const role = item?.role === 'model' ? 'assistant' : item?.role === 'system' ? 'system' : 'user';
    const content = (item?.parts || []).map((part) => part?.text || '').filter(Boolean).join('\n').trim();
    if (content) messages.push({ role, content });
  }
  return messages;
};

const getJsonResponseFormat = (body = {}, feature = 'prep_a_pig_analysis') => {
  const generation = body.generationConfig || body.generation_config || {};
  const schema = generation.responseJsonSchema || generation.response_json_schema;
  if (schema) {
    const makeStrict = (value) => {
      if (Array.isArray(value)) return value.map(makeStrict);
      if (!value || typeof value !== 'object') return value;
      const output = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, makeStrict(child)]));
      if (output.type === 'object') {
        output.additionalProperties = false;
        if (output.properties) output.required = Object.keys(output.properties);
      }
      return output;
    };
    return {
      type: 'json_schema',
      json_schema: {
        name: String(feature).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'prep_a_pig_analysis',
        strict: true,
        schema: makeStrict(schema),
      },
    };
  }
  if (generation.responseMimeType === 'application/json' || generation.response_mime_type === 'application/json') {
    return { type: 'json_object' };
  }
  return null;
};

export const parseStructuredJson = (value) => {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = (fenced?.[1] || text).trim();
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch { /* Try a single balanced object after optional prose. */ }

  const start = candidate.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < candidate.length; index += 1) {
    const character = candidate[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(candidate.slice(start, index + 1));
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
        } catch { return null; }
      }
    }
  }
  return null;
};

const extractOpenRouterText = (payload) => {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) return content.map((part) => part?.text || '').join('').trim();
  return '';
};

const extractProviderText = (payload) => payload?.candidates?.[0]?.content?.parts
  ?.map((part) => part?.text || '').join('').trim() || extractOpenRouterText(payload);

const validateProviderPayload = (result, validator) => {
  if (typeof validator !== 'function') return result;
  const parsed = parseStructuredJson(extractProviderText(result?.payload));
  let valid = false;
  try { valid = Boolean(parsed && validator(parsed)); } catch { valid = false; }
  if (!valid) {
    throw new AiProviderError('schema_validation', {
      provider: result?.provider || 'unknown',
      model: result?.model || result?.payload?.modelVersion || null,
      providerStatus: 200,
      requestId: result?.requestId || null,
    });
  }
  return result;
};

const getOpenRouterSources = (payload) => {
  const message = payload?.choices?.[0]?.message || {};
  const annotations = message.annotations || message.citations || [];
  return annotations.map((annotation) => {
    const citation = annotation?.url_citation || annotation;
    return {
      title: citation?.title || annotation?.title || citation?.url || annotation?.url || 'OpenRouter web source',
      url: citation?.url || annotation?.url || annotation?.sourceUrl || annotation?.source || null,
    };
  }).filter((source) => source.url);
};

const makeGeminiCompatiblePayload = (payload, text) => {
  const sources = getOpenRouterSources(payload);
  return {
    modelVersion: payload.model || null,
    usageMetadata: payload.usage ? {
      promptTokenCount: payload.usage.prompt_tokens ?? null,
      candidatesTokenCount: payload.usage.completion_tokens ?? null,
    } : null,
    candidates: [{
      finishReason: payload.choices?.[0]?.finish_reason || 'STOP',
      content: { parts: [{ text }] },
      ...(sources.length ? { groundingMetadata: { groundingChunks: sources.map((source) => ({ web: { uri: source.url, title: source.title } })) } } : {}),
    }],
  };
};

export const createAiProviderService = ({
  getEnvironment = () => process.env,
  requestGemini = requestGeminiApi,
  logger = console,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
} = {}) => {
  const callGemini = async ({ model, baseUrl, feature, apiKey, body, validateResponse, fetchImpl, signal, timeoutMs, maxRetries, retryBaseDelayMs, storage }) => {
    if (!String(apiKey || '').trim()) throw new AiProviderError('not_configured', { provider: 'gemini', model });
    try {
      const result = await requestGemini({ model, baseUrl, feature, apiKey, body, validateResponse, fetchImpl, signal, timeoutMs, maxRetries, retryBaseDelayMs, storage });
      return { ...result, provider: 'gemini', model: result.payload?.modelVersion || model };
    } catch (error) {
      if (error && typeof error === 'object') {
        error.provider ||= 'gemini';
        error.model ||= model;
      }
      throw error;
    }
  };

  const requestOpenRouter = async ({ feature, model, baseUrl, apiKey, body, validateResponse, fetchImpl, signal, timeoutMs, maxRetries, retryBaseDelayMs }) => {
    const endpoint = getOpenRouterEndpoint(baseUrl);
    const requestId = randomUUID();
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'X-Title': 'PrepAPig',
    };
    const referer = String(getEnvironment().OPENROUTER_HTTP_REFERER || '').trim();
    if (referer) headers['HTTP-Referer'] = referer;
    const messages = geminiContentsToMessages(body);
    if (!messages.length) throw new AiProviderError('invalid_request', { model, requestId });

    const responseFormat = getJsonResponseFormat(body, feature);
    const requestBody = {
      ...(responseFormat ? { response_format: responseFormat } : {}),
      model,
      messages,
      stream: false,
      provider: {
        max_price: { prompt: 0, completion: 0 },
        require_parameters: true,
      },
    };
    let jsonObjectFallback = false;
    let retryCount = 0;
    let lastFailure;
    while (retryCount <= maxRetries) {
      const attemptNumber = retryCount + (jsonObjectFallback ? 2 : 1);
      const startedAt = now();
      const controller = new AbortController();
      const abortFromCaller = () => controller.abort(signal.reason);
      if (signal?.aborted) controller.abort(signal.reason);
      else signal?.addEventListener('abort', abortFromCaller, { once: true });
      const timeout = setTimeout(() => controller.abort(new DOMException('AI provider request timed out', 'TimeoutError')), timeoutMs);
      let status = null;
      try {
        safeLog(logger, 'info', { event: 'ai_provider_request_started', provider: 'openrouter', feature, model, requestId, attempt: attemptNumber, responseFormat: requestBody.response_format?.type || null });
        const response = await fetchImpl(endpoint, {
          method: 'POST', headers, body: JSON.stringify(requestBody), signal: controller.signal,
        });
        status = response.status;
        const responseText = await response.text();
        let payload;
        try { payload = responseText ? JSON.parse(responseText) : null; } catch { payload = null; }
        if (!response.ok) {
          const failure = classifyOpenRouterFailure({ status, payload, retryAfter: response.headers?.get?.('retry-after') });
          const upstreamText = [payload?.error?.code, payload?.error?.type, payload?.error?.message].filter(Boolean).join(' ').toLowerCase();
          const schemaUnsupported = responseFormat?.type === 'json_schema'
            && !jsonObjectFallback
            && /response[_ -]?format|json[_ -]?schema|structured output/.test(upstreamText)
            && /unsupported|not supported|does not support|not available/.test(upstreamText);
          const noCompatibleSchemaEndpoint = responseFormat?.type === 'json_schema'
            && !jsonObjectFallback
            && status === 404
            && /no endpoints found.*requested parameters|no endpoints.*handle.*parameters/.test(upstreamText);
          if (schemaUnsupported || noCompatibleSchemaEndpoint) {
            jsonObjectFallback = true;
            requestBody.response_format = { type: 'json_object' };
            // `require_parameters` can cause OpenRouter to return 404 when no free
            // endpoint supports strict JSON Schema. Keep the zero-price cap, but
            // let the endpoint attempt JSON mode; the application still validates
            // every parsed result against its feature schema before returning it.
            delete requestBody.provider.require_parameters;
            safeLog(logger, 'warn', {
              event: 'ai_provider_schema_mode_downgraded',
              provider: 'openrouter',
              feature,
              model,
              requestId,
              providerStatus: status,
              reason: noCompatibleSchemaEndpoint ? 'no_compatible_json_schema_endpoint' : 'json_schema_unsupported',
            });
            continue;
          }
          lastFailure = new AiProviderError(failure.category, {
            provider: 'openrouter', model, providerStatus: status, retryAfterSeconds: failure.retryAfterSeconds, requestId,
          });
          safeLog(logger, 'warn', { event: 'ai_provider_request_failed', provider: 'openrouter', feature, model, requestId, attempt: attemptNumber, providerStatus: status, category: failure.category, latencyMs: Math.max(0, now() - startedAt), validationResult: null });
          if (failure.retryable && retryCount < maxRetries) {
            const providerDelay = failure.retryAfterSeconds == null ? 0 : Math.ceil(failure.retryAfterSeconds * 1000);
            if (providerDelay <= MAX_RETRY_DELAY_MS) {
              const exponentialDelay = Math.min(retryBaseDelayMs * (2 ** retryCount), MAX_RETRY_DELAY_MS);
              const jitteredDelay = Math.min(MAX_RETRY_DELAY_MS, Math.round(exponentialDelay * (0.9 + random() * 0.2)));
              retryCount += 1;
              await sleep(Math.max(providerDelay, jitteredDelay));
              continue;
            }
          }
          throw lastFailure;
        }
        const text = extractOpenRouterText(payload);
        const finishReason = String(payload?.choices?.[0]?.finish_reason || '').toLowerCase();
        const structured = text ? parseStructuredJson(text) : null;
        let category = !text ? 'empty_response' : !structured
          ? finishReason === 'length' ? 'truncated_response' : 'invalid_json'
          : null;
        if (!category && typeof validateResponse === 'function') {
          let valid = false;
          try { valid = Boolean(validateResponse(structured)); } catch { valid = false; }
          if (!valid) category = 'schema_validation';
        }
        if (category) {
          lastFailure = new AiProviderError(category, { provider: 'openrouter', model: payload?.model || model, providerStatus: status, requestId });
          safeLog(logger, 'warn', { event: 'ai_provider_response_rejected', provider: 'openrouter', feature, model: payload?.model || model, requestId, attempt: attemptNumber, providerStatus: status, category, finishReason: finishReason || null, latencyMs: Math.max(0, now() - startedAt), validationResult: false });
          if (retryCount < maxRetries) {
            retryCount += 1;
            await sleep(Math.min(MAX_RETRY_DELAY_MS, retryBaseDelayMs * (2 ** (retryCount - 1))));
            continue;
          }
          throw lastFailure;
        }
        const resolvedModel = String(payload?.model || model);
        const latencyMs = Math.max(0, now() - startedAt);
        safeLog(logger, 'info', { event: 'ai_provider_request_succeeded', provider: 'openrouter', feature, model: resolvedModel, requestId, attempt: attemptNumber, latencyMs, validationResult: true, promptTokens: payload?.usage?.prompt_tokens ?? null, outputTokens: payload?.usage?.completion_tokens ?? null });
        return {
          payload: makeGeminiCompatiblePayload(payload, text),
          provider: 'openrouter', model: resolvedModel, requestId, latencyMs,
        };
      } catch (error) {
        if (error instanceof AiProviderError) throw error;
        const failure = classifyOpenRouterFailure({ status, error: controller.signal.aborted ? controller.signal.reason || error : error });
        lastFailure = new AiProviderError(failure.category, { provider: 'openrouter', model, providerStatus: status, requestId });
        safeLog(logger, 'warn', { event: 'ai_provider_request_failed', provider: 'openrouter', feature, model, requestId, attempt: attemptNumber, providerStatus: status, category: failure.category, latencyMs: Math.max(0, now() - startedAt), validationResult: null });
        if (failure.retryable && retryCount < maxRetries && !signal?.aborted) {
          const exponentialDelay = Math.min(retryBaseDelayMs * (2 ** retryCount), MAX_RETRY_DELAY_MS);
          const jitteredDelay = Math.min(MAX_RETRY_DELAY_MS, Math.round(exponentialDelay * (0.9 + random() * 0.2)));
          retryCount += 1;
          await sleep(jitteredDelay);
          continue;
        }
        throw lastFailure;
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abortFromCaller);
      }
    }
    throw lastFailure || new AiProviderError('provider_error', { model });
  };

  const request = async ({
    feature,
    model,
    apiKey,
    openRouterApiKey,
    body,
    openRouterOptions,
    validateResponse,
    fetchImpl = fetch,
    signal,
    timeoutMs,
    maxRetries,
    storage,
  } = {}) => {
    if (!feature || !body || typeof body !== 'object') throw new AiProviderError('invalid_request');
    const environment = getEnvironment();
    const config = getAiProviderConfig(environment);
    const attemptTimeoutMs = readPositiveInteger(timeoutMs ?? environment.AI_REQUEST_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 120_000);
    const totalTimeoutMs = readPositiveInteger(environment.AI_TOTAL_TIMEOUT_MS, 90_000, 180_000);
    const retryValue = maxRetries ?? environment.AI_MAX_RETRIES;
    const retries = String(retryValue ?? '').trim() && Number.isSafeInteger(Number(retryValue))
      ? Math.min(3, Math.max(0, Number(retryValue)))
      : DEFAULT_MAX_RETRIES;
    const geminiRetryValue = environment.GEMINI_MAX_RETRIES;
    const geminiRetries = String(geminiRetryValue ?? '').trim() && Number.isSafeInteger(Number(geminiRetryValue))
      ? Math.min(1, Math.max(0, Number(geminiRetryValue)))
      : Math.min(1, retries);
    const retryBaseDelayMs = readPositiveInteger(environment.AI_RETRY_BASE_DELAY_MS, DEFAULT_RETRY_BASE_DELAY_MS, MAX_RETRY_DELAY_MS);
    const geminiModel = getGeminiModel(model || environment.GEMINI_MODEL);
    const geminiKey = String(apiKey || getGeminiApiKey(environment)).trim();
    const totalController = new AbortController();
    const abortFromCaller = () => totalController.abort();
    if (signal?.aborted) totalController.abort();
    else signal?.addEventListener('abort', abortFromCaller, { once: true });
    const overallTimeout = setTimeout(() => totalController.abort(new DOMException('AI analysis timed out', 'TimeoutError')), totalTimeoutMs);
    const requestSignal = totalController.signal;

    try {
      if (config.provider === 'gemini') {
        const result = await callGemini({ model: geminiModel, baseUrl: config.geminiBaseUrl, feature, apiKey: geminiKey, body, validateResponse, fetchImpl, signal: requestSignal, timeoutMs: attemptTimeoutMs, maxRetries: geminiRetries, retryBaseDelayMs, storage });
        return { ...validateProviderPayload(result, validateResponse), fallbackReason: null };
      }
      if (config.provider !== 'openrouter') throw new AiProviderError('not_configured', { provider: config.provider });

      let primaryFailure;
      try {
        if (!config.hasOpenRouterKey && !String(openRouterApiKey || '').trim()) {
          throw new AiProviderError('not_configured', { provider: 'openrouter', model: config.openRouterModel });
        }
        return await requestOpenRouter({
          feature,
          model: config.openRouterModel,
          baseUrl: config.openRouterBaseUrl,
          apiKey: String(openRouterApiKey || environment.OPENROUTER_API_KEY || '').trim(),
          body,
          validateResponse,
          fetchImpl,
          signal: requestSignal,
          timeoutMs: attemptTimeoutMs,
          maxRetries: retries,
          retryBaseDelayMs,
        });
      } catch (error) {
        primaryFailure = error instanceof AiProviderError
          ? error
          : new AiProviderError('provider_error', { provider: 'openrouter', model: config.openRouterModel });
      }
      if (requestSignal.aborted || primaryFailure.category === 'cancelled') throw primaryFailure;
      const fallbackEligible = [
        'not_configured', 'authentication', 'billing', 'permission', 'provider_not_found', 'quota_rpm',
        'timeout', 'network', 'provider_error', 'empty_response', 'invalid_json', 'truncated_response', 'schema_validation',
      ].includes(primaryFailure.category);
      if (config.fallbackProvider !== 'gemini' || !fallbackEligible) throw primaryFailure;

      const fallbackStartedAt = now();
      safeLog(logger, 'warn', {
        event: 'ai_provider_fallback_started', provider: 'gemini', primaryProvider: 'openrouter', feature,
        model: config.geminiModel, fallbackReason: primaryFailure.category, providerStatus: primaryFailure.providerStatus,
        requestId: primaryFailure.requestId || null, validationResult: null,
      });
      try {
        const result = await callGemini({
          model: config.geminiModel,
          baseUrl: config.geminiBaseUrl,
          feature,
          apiKey: geminiKey,
          body,
          validateResponse,
          fetchImpl,
          signal: requestSignal,
          timeoutMs: attemptTimeoutMs,
          maxRetries: geminiRetries,
          retryBaseDelayMs,
          storage,
        });
        const validated = validateProviderPayload(result, validateResponse);
        const durationMs = Math.max(0, now() - fallbackStartedAt);
        safeLog(logger, 'info', {
          event: 'ai_provider_fallback_succeeded', provider: 'gemini', feature, model: validated.model,
          fallbackReason: primaryFailure.category, durationMs, validationResult: true,
        });
        return { ...validated, fallbackReason: primaryFailure.category };
      } catch (error) {
        const fallbackFailure = error instanceof AiProviderError
          ? error
          : new AiProviderError(error?.category || 'provider_error', { provider: 'gemini', model: config.geminiModel, providerStatus: error?.providerStatus ?? null });
        const durationMs = Math.max(0, now() - fallbackStartedAt);
        safeLog(logger, 'error', {
          event: 'ai_provider_fallback_failed', provider: 'gemini', primaryProvider: 'openrouter', feature,
          model: fallbackFailure.model || config.geminiModel, fallbackReason: primaryFailure.category,
          fallbackErrorCategory: fallbackFailure.category, durationMs,
          validationResult: ['empty_response', 'invalid_json', 'truncated_response', 'schema_validation'].includes(fallbackFailure.category) ? false : null,
        });
        if (requestSignal.aborted && signal?.aborted) throw new AiProviderError('cancelled', { provider: 'gemini', model: config.geminiModel });
        if (['app_quota_rpm', 'app_quota_daily', 'app_quota_tpm', 'budget_unavailable', 'request_in_progress', 'cancelled'].includes(fallbackFailure.category)) throw error;
        throw new AiProviderError('fallback_unavailable', { provider: 'gemini', model: config.geminiModel, requestId: primaryFailure.requestId });
      }
    } finally {
      clearTimeout(overallTimeout);
      signal?.removeEventListener('abort', abortFromCaller);
    }
  };

  return { request };
};

export const aiProviderService = createAiProviderService();
export const requestAiProvider = (options) => aiProviderService.request(options);
