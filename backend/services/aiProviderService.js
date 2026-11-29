import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { getGeminiModel } from './geminiModel.js';
import { AiGovernanceError, requestGeminiApi } from './aiGovernanceService.js';

export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_DEFAULT_PRESET = '@preset/prep-a-pig';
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
  const fallbackValue = String(environment.AI_FALLBACK_PROVIDER || '').trim().toLowerCase();
  const fallbackProvider = fallbackValue === 'gemini' ? 'gemini' : null;
  return {
    provider,
    fallbackProvider,
    openRouterModel: String(environment.OPENROUTER_MODEL || '').trim() || OPENROUTER_DEFAULT_PRESET,
    openRouterBaseUrl: String(environment.OPENROUTER_BASE_URL || '').trim() || OPENROUTER_DEFAULT_BASE_URL,
    hasOpenRouterKey: Boolean(String(environment.OPENROUTER_API_KEY || '').trim()),
    hasGeminiKey: Boolean(getGeminiApiKey(environment)),
  };
};

export const getAiProviderCacheModel = (environment = process.env) => {
  const config = getAiProviderConfig(environment);
  const geminiModel = getGeminiModel(environment.GEMINI_MODEL);
  const primary = config.provider === 'openrouter'
    ? `openrouter:${config.openRouterModel}`
    : config.provider === 'gemini' ? `gemini:${geminiModel}` : `unsupported:${config.provider}`;
  return config.fallbackProvider === 'gemini' && config.provider !== 'gemini'
    ? `${primary}>gemini:${geminiModel}`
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
  else if (status === 402) {
    category = 'quota_unknown';
    retryable = /in.?flight budget|temporarily unavailable|try again/.test(text);
  } else if (status === 403 || /forbidden|permission denied/.test(text)) category = 'permission';
  else if (status === 404) category = 'provider_not_found';
  else if (status === 429) { category = 'quota_rpm'; retryable = true; }
  else if (status === 408) { category = 'network'; retryable = true; }
  else if (status != null && status >= 500) { category = 'provider_error'; retryable = true; }
  else if (!status || error?.name === 'AbortError' || error instanceof TypeError) { category = 'network'; retryable = true; }
  const retryAfterSeconds = clampRetryAfter(retryAfter);
  return { category, retryable, providerStatus: status || null, retryAfterSeconds };
};

export class AiProviderError extends Error {
  constructor(category, { provider = 'openrouter', model = null, providerStatus = null, retryAfterSeconds = null, requestId = null } = {}) {
    const safeMessage = {
      not_configured: 'AI analysis is not configured on the backend.',
      invalid_request: 'The AI provider rejected the analysis request format.',
      authentication: 'AI provider authentication failed. Check the backend key configuration.',
      permission: 'AI provider permission denied. Check the configured project and preset access.',
      quota_unknown: 'AI provider credits or quota are exhausted or unavailable.',
      quota_rpm: 'AI provider request rate limit reached. Wait before trying again.',
      provider_not_found: 'The AI provider endpoint or configured preset was not found.',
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
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new AiProviderError('not_configured');
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (path.endsWith('/chat/completions')) return url.toString().replace(/\/$/, '');
  url.pathname = `${path}/chat/completions`.replace(/^\/\//, '/');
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

const getJsonResponseFormat = (body = {}) => {
  const generation = body.generationConfig || body.generation_config || {};
  const schema = generation.responseJsonSchema || generation.response_json_schema;
  if (schema) {
    const makeStrict = (value) => {
      if (Array.isArray(value)) return value.map(makeStrict);
      if (!value || typeof value !== 'object') return value;
      const output = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, makeStrict(child)]));
      if (output.type === 'object') {
        output.additionalProperties = false;
        if (output.properties && !output.required) output.required = Object.keys(output.properties);
      }
      return output;
    };
    return {
      type: 'json_schema',
      json_schema: {
        name: 'prep_a_pig_analysis',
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

const parseOpenRouterJson = (text) => {
  try { return JSON.parse(text); } catch { return null; }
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
  const parsed = parseOpenRouterJson(extractProviderText(result?.payload));
  let valid = false;
  try { valid = Boolean(parsed && validator(parsed)); } catch { valid = false; }
  if (!valid) {
    throw new AiProviderError('provider_error', {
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
  const callGemini = async ({ model, feature, apiKey, body, validateResponse, fetchImpl, signal, timeoutMs, maxRetries, retryBaseDelayMs, storage }) => {
    if (!String(apiKey || '').trim()) throw new AiProviderError('not_configured', { provider: 'gemini', model });
    try {
      const result = await requestGemini({ model, feature, apiKey, body, validateResponse, fetchImpl, signal, timeoutMs, maxRetries, retryBaseDelayMs, storage });
      return { ...result, provider: 'gemini', model: result.payload?.modelVersion || model };
    } catch (error) {
      if (error && typeof error === 'object') {
        error.provider ||= 'gemini';
        error.model ||= model;
      }
      throw error;
    }
  };

  const requestOpenRouter = async ({ feature, model, baseUrl, apiKey, body, openRouterOptions, validateResponse, fetchImpl, signal, timeoutMs, maxRetries, retryBaseDelayMs }) => {
    const endpoint = getOpenRouterEndpoint(baseUrl);
    const requestId = randomUUID();
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'X-Title': 'PrepAPig',
    };
    const referer = String(getEnvironment().OPENROUTER_HTTP_REFERER || '').trim();
    if (referer) headers['HTTP-Referer'] = referer;
    const messages = Array.isArray(openRouterOptions?.messages)
      ? openRouterOptions.messages
      : geminiContentsToMessages(body);
    if (!messages.length) throw new AiProviderError('invalid_request', { model, requestId });
    const requestBody = {
      ...(getJsonResponseFormat(body) ? { response_format: getJsonResponseFormat(body) } : {}),
      ...openRouterOptions,
      model,
      messages,
      stream: false,
    };
    delete requestBody.signal;

    let lastFailure;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const startedAt = now();
      const controller = new AbortController();
      const abortFromCaller = () => controller.abort();
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener('abort', abortFromCaller, { once: true });
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      let status = null;
      try {
        safeLog(logger, 'info', { event: 'ai_provider_request_started', provider: 'openrouter', feature, model, requestId, attempt: attempt + 1 });
        const response = await fetchImpl(endpoint, {
          method: 'POST', headers, body: JSON.stringify(requestBody), signal: controller.signal,
        });
        status = response.status;
        const responseText = await response.text();
        let payload;
        try { payload = responseText ? JSON.parse(responseText) : null; } catch { payload = null; }
        if (!response.ok) {
          const failure = classifyOpenRouterFailure({ status, payload, retryAfter: response.headers?.get?.('retry-after') });
          lastFailure = new AiProviderError(failure.category, {
            provider: 'openrouter', model, providerStatus: status, retryAfterSeconds: failure.retryAfterSeconds, requestId,
          });
          safeLog(logger, 'warn', { event: 'ai_provider_request_failed', provider: 'openrouter', feature, model, requestId, attempt: attempt + 1, providerStatus: status, category: failure.category, latencyMs: Math.max(0, now() - startedAt) });
          if (failure.retryable && attempt < maxRetries) {
            const providerDelay = failure.retryAfterSeconds == null ? 0 : Math.ceil(failure.retryAfterSeconds * 1000);
            if (providerDelay <= MAX_RETRY_DELAY_MS) {
              const exponentialDelay = Math.min(retryBaseDelayMs * (2 ** attempt), MAX_RETRY_DELAY_MS);
              const jitteredDelay = Math.min(MAX_RETRY_DELAY_MS, Math.round(exponentialDelay * (0.9 + random() * 0.2)));
              await sleep(Math.max(providerDelay, jitteredDelay));
              continue;
            }
          }
          throw lastFailure;
        }
        const text = extractOpenRouterText(payload);
        if (!text) {
          lastFailure = new AiProviderError('provider_error', { provider: 'openrouter', model: payload?.model || model, providerStatus: status, requestId });
          if (attempt < maxRetries) {
            const delay = Math.min(MAX_RETRY_DELAY_MS, retryBaseDelayMs * (2 ** attempt));
            await sleep(delay);
            continue;
          }
          throw lastFailure;
        }
        const shouldValidateJson = Boolean(requestBody.response_format || typeof validateResponse === 'function');
        const structured = shouldValidateJson ? parseOpenRouterJson(text) : null;
        let validStructuredResponse = Boolean(structured);
        if (validStructuredResponse && typeof validateResponse === 'function') {
          try { validStructuredResponse = Boolean(validateResponse(structured)); } catch { validStructuredResponse = false; }
        }
        if (shouldValidateJson && !validStructuredResponse) {
          lastFailure = new AiProviderError('provider_error', { provider: 'openrouter', model: payload?.model || model, providerStatus: status, requestId });
          if (attempt < maxRetries) {
            await sleep(Math.min(MAX_RETRY_DELAY_MS, retryBaseDelayMs * (2 ** attempt)));
            continue;
          }
          throw lastFailure;
        }
        const resolvedModel = String(payload?.model || model);
        const latencyMs = Math.max(0, now() - startedAt);
        safeLog(logger, 'info', { event: 'ai_provider_request_succeeded', provider: 'openrouter', feature, model: resolvedModel, requestId, attempt: attempt + 1, latencyMs, promptTokens: payload?.usage?.prompt_tokens ?? null, outputTokens: payload?.usage?.completion_tokens ?? null });
        return {
          payload: makeGeminiCompatiblePayload(payload, text),
          provider: 'openrouter', model: resolvedModel, requestId, latencyMs,
        };
      } catch (error) {
        if (error instanceof AiProviderError) throw error;
        const failure = classifyOpenRouterFailure({ status, error });
        lastFailure = new AiProviderError(failure.category, { provider: 'openrouter', model, providerStatus: status, requestId });
        safeLog(logger, 'warn', { event: 'ai_provider_request_failed', provider: 'openrouter', feature, model, requestId, attempt: attempt + 1, providerStatus: status, category: failure.category, latencyMs: Math.max(0, now() - startedAt) });
        if (failure.retryable && attempt < maxRetries && !signal?.aborted) {
          const exponentialDelay = Math.min(retryBaseDelayMs * (2 ** attempt), MAX_RETRY_DELAY_MS);
          const jitteredDelay = Math.min(MAX_RETRY_DELAY_MS, Math.round(exponentialDelay * (0.9 + random() * 0.2)));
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
    model = getGeminiModel(),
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
    const retryBaseDelayMs = readPositiveInteger(environment.AI_RETRY_BASE_DELAY_MS, DEFAULT_RETRY_BASE_DELAY_MS, MAX_RETRY_DELAY_MS);
    const geminiModel = getGeminiModel(model || environment.GEMINI_MODEL);
    const geminiKey = String(apiKey || getGeminiApiKey(environment)).trim();
    const totalController = new AbortController();
    const abortFromCaller = () => totalController.abort();
    if (signal?.aborted) totalController.abort();
    else signal?.addEventListener('abort', abortFromCaller, { once: true });
    const overallTimeout = setTimeout(() => totalController.abort(), totalTimeoutMs);
    const requestSignal = totalController.signal;

    try {
      if (config.provider === 'gemini') {
        const result = await callGemini({ model: geminiModel, feature, apiKey: geminiKey, body, validateResponse, fetchImpl, signal: requestSignal, timeoutMs: attemptTimeoutMs, maxRetries: retries, retryBaseDelayMs, storage });
        return validateProviderPayload(result, validateResponse);
      }
      if (config.provider !== 'openrouter') throw new AiProviderError('not_configured', { provider: config.provider });

      let primaryError;
      if (config.hasOpenRouterKey || String(openRouterApiKey || '').trim()) {
        try {
          return await requestOpenRouter({
            feature,
            model: config.openRouterModel,
            baseUrl: config.openRouterBaseUrl,
            apiKey: String(openRouterApiKey || environment.OPENROUTER_API_KEY || '').trim(),
            body,
            openRouterOptions,
            validateResponse,
            fetchImpl,
            signal: requestSignal,
            timeoutMs: attemptTimeoutMs,
            maxRetries: retries,
            retryBaseDelayMs,
          });
        } catch (error) {
          primaryError = error;
        }
      } else {
        primaryError = new AiProviderError('not_configured', { provider: 'openrouter', model: config.openRouterModel });
      }

      if (requestSignal.aborted) throw primaryError;
      if (config.fallbackProvider === 'gemini') {
        try {
          safeLog(logger, 'warn', { event: 'ai_provider_fallback_started', fromProvider: 'openrouter', toProvider: 'gemini', feature, category: primaryError.category || 'provider_error', providerStatus: primaryError.providerStatus || null });
          const result = await callGemini({ model: geminiModel, feature, apiKey: geminiKey, body, validateResponse, fetchImpl, signal: requestSignal, timeoutMs: attemptTimeoutMs, maxRetries: retries, retryBaseDelayMs, storage });
          const validated = validateProviderPayload(result, validateResponse);
          return { ...validated, provider: 'gemini', model: result.payload?.modelVersion || geminiModel, fallbackFrom: 'openrouter' };
        } catch (fallbackError) {
          safeLog(logger, 'error', { event: 'ai_provider_fallback_failed', fromProvider: 'openrouter', toProvider: 'gemini', feature, category: fallbackError.category || 'provider_error', providerStatus: fallbackError.providerStatus || null });
          if (fallbackError instanceof AiGovernanceError || fallbackError instanceof AiProviderError) throw fallbackError;
        }
      }
      throw primaryError;
    } finally {
      clearTimeout(overallTimeout);
      signal?.removeEventListener('abort', abortFromCaller);
    }
  };

  return { request };
};

export const aiProviderService = createAiProviderService();
export const requestAiProvider = (options) => aiProviderService.request(options);
