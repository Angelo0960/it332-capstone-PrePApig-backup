import assert from 'node:assert/strict';
import test from 'node:test';
import { AiGovernanceError, createAiGovernanceService, classifyGeminiFailure, getGeminiModelBudget, getAiErrorHttpStatus } from '../services/aiGovernanceService.js';

const makeStorage = () => {
  const cache = new Map();
  const locks = new Map();
  const usage = [];
  return {
    cache,
    usage,
    async getAnalysisCache(key) { return cache.get(key) || null; },
    async saveAnalysisCache(record) { cache.set(record.cacheKey, record); },
    async claimAnalysis(key, token, leaseMs, now) {
      const lock = locks.get(key);
      if (lock && lock.expiresAt > now) return false;
      locks.set(key, { token, expiresAt: now + leaseMs });
      return true;
    },
    async releaseAnalysis(key, token) {
      if (locks.get(key)?.token === token) locks.delete(key);
    },
    async reserveGeminiRequest(model, feature, budget, requestId, now, inputTokens = 0) {
      const minuteRows = usage.filter((entry) => entry.model === model && now - entry.at < 60_000);
      const minuteCount = minuteRows.length;
      const dayKey = (time) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(time));
      const dayCount = usage.filter((entry) => entry.model === model && dayKey(entry.at) === dayKey(now)).length;
      const minuteTokens = minuteRows.reduce((sum, entry) => sum + (entry.inputTokens || 0), 0);
      if (dayCount >= budget.daily) return { allowed: false, category: 'quota_daily', retryAfterSeconds: 3600 };
      if (minuteCount >= budget.rpm) return { allowed: false, category: 'quota_rpm', retryAfterSeconds: 60 };
      if (budget.tpm && minuteTokens + inputTokens > budget.tpm) return { allowed: false, category: 'quota_tpm', retryAfterSeconds: 60 };
      const event = { id: usage.length + 1, model, feature, at: now, inputTokens, status: 'started' };
      usage.push(event);
      return { allowed: true, usageId: event.id, minuteCount: minuteCount + 1, dailyCount: dayCount + 1 };
    },
    async finishGeminiRequest(id, result) {
      const event = usage.find((entry) => entry.id === id);
      if (event) Object.assign(event, result);
    },
  };
};

test('uses explicit app budgets for supported models and keeps unknown-model behavior conservative', () => {
  assert.deepEqual(getGeminiModelBudget('gemini-3.8-flash'), { rpm: 5, daily: 20 });
  assert.deepEqual(getGeminiModelBudget('gemini-3.6-flash'), { rpm: 4, daily: 16 });
  assert.deepEqual(getGeminiModelBudget('gemini-3.5-flash-lite'), { rpm: 12, daily: 400 });
  assert.deepEqual(getGeminiModelBudget('gemma-4-31b-it'), { rpm: 30, daily: 14_400, tpm: 16_000, maxInputTokens: 16_000, maxOutputTokens: 32_768 });
  assert.deepEqual(getGeminiModelBudget('unlisted-model'), { rpm: 4, daily: 16 });
});

test('allows Gemma 4 31B request and token budgets to be overridden independently', () => {
  assert.deepEqual(getGeminiModelBudget('gemma-4-31b-it', {
    GEMINI_GEMMA_4_31B_RPM_LIMIT: '12',
    GEMINI_GEMMA_4_31B_RPD_LIMIT: '900',
    GEMINI_GEMMA_4_31B_TPM_LIMIT: '8000',
    GEMINI_GEMMA_4_31B_MAX_INPUT_TOKENS: '6000',
    GEMINI_GEMMA_4_31B_MAX_OUTPUT_TOKENS: '4096',
  }), { rpm: 12, daily: 900, tpm: 8000, maxInputTokens: 6000, maxOutputTokens: 4096 });
  assert.deepEqual(getGeminiModelBudget('gemma-4-31b-it', {
    GEMINI_GEMMA_4_31B_RPM_LIMIT: '0',
    GEMINI_GEMMA_4_31B_RPD_LIMIT: 'invalid',
    GEMINI_GEMMA_4_31B_TPM_LIMIT: '-1',
    GEMINI_GEMMA_4_31B_MAX_INPUT_TOKENS: 'NaN',
    GEMINI_GEMMA_4_31B_MAX_OUTPUT_TOKENS: '0',
  }), { rpm: 30, daily: 14_400, tpm: 16_000, maxInputTokens: 16_000, maxOutputTokens: 32_768 });
  assert.deepEqual(getGeminiModelBudget('gemma-4-31b-it', {
    GEMINI_GEMMA_4_31B_TPM_LIMIT: '8000',
    GEMINI_GEMMA_4_31B_MAX_INPUT_TOKENS: '12000',
    GEMINI_GEMMA_4_31B_MAX_OUTPUT_TOKENS: '64000',
  }), { rpm: 30, daily: 14_400, tpm: 8000, maxInputTokens: 8000, maxOutputTokens: 32_768 });
});

test('allows the active project budget to override the observed default for Gemini 3.8 Flash', () => {
  assert.deepEqual(getGeminiModelBudget('gemini-3.8-flash', {
    GEMINI_38_FLASH_RPM_LIMIT: '3',
    GEMINI_38_FLASH_DAILY_LIMIT: '12',
  }), { rpm: 3, daily: 12 });
  assert.deepEqual(getGeminiModelBudget('gemini-3.8-flash', {
    GEMINI_38_FLASH_RPM_LIMIT: 'invalid',
    GEMINI_38_FLASH_DAILY_LIMIT: '0',
  }), { rpm: 5, daily: 20 });
});

test('uses Gemini countTokens plus a safety margin before reserving Gemma input TPM', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({
    storage,
    environment: {
      GEMINI_GEMMA_4_31B_TPM_LIMIT: '512',
      GEMINI_GEMMA_4_31B_MAX_INPUT_TOKENS: '512',
    },
    sleep: async () => {},
  });
  const calls = [];
  await service.requestGemini({
    model: 'gemma-4-31b-it',
    feature: 'token-count-test',
    apiKey: 'synthetic-key',
    body: { contents: [{ role: 'user', parts: [{ text: 'a'.repeat(1000) }] }] },
    fetchImpl: async (url, options) => {
      const requestBody = JSON.parse(options.body);
      calls.push({ url: String(url), body: requestBody });
      if (String(url).endsWith(':countTokens')) {
        return new Response(JSON.stringify({ totalTokens: 256 }), { status: 200 });
      }
      assert.equal(storage.usage[0].inputTokens, 512);
      return new Response(JSON.stringify({
        usageMetadata: { promptTokenCount: 300 },
        candidates: [{ content: { parts: [{ text: 'ok' }] } }],
      }), { status: 200 });
    },
  });
  assert.deepEqual(calls.map(({ url }) => url), [
    'https://generativelanguage.googleapis.com/v1beta/models/gemma-4-31b-it:countTokens',
    'https://generativelanguage.googleapis.com/v1beta/models/gemma-4-31b-it:generateContent',
  ]);
  assert.equal(calls[0].body.generateContentRequest.model, 'models/gemma-4-31b-it');
  assert.equal(storage.usage[0].inputTokens, 300);
});

test('keeps concurrent Gemma TPM reservations conservative until each generation finishes', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({
    storage,
    environment: {
      GEMINI_GEMMA_4_31B_TPM_LIMIT: '16000',
      GEMINI_GEMMA_4_31B_MAX_INPUT_TOKENS: '16000',
    },
    sleep: async () => {},
  });
  let releaseGeneration;
  const generationGate = new Promise((resolve) => { releaseGeneration = resolve; });
  let countCalls = 0;
  let generationCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith(':countTokens')) {
      countCalls += 1;
      return new Response(JSON.stringify({ totalTokens: 8000 }), { status: 200 });
    }
    generationCalls += 1;
    await generationGate;
    return new Response(JSON.stringify({ usageMetadata: { promptTokenCount: 7900 }, candidates: [] }), { status: 200 });
  };
  const first = service.requestGemini({ model: 'gemma-4-31b-it', feature: 'concurrency', apiKey: 'synthetic-key', body: {}, fetchImpl });
  while (generationCalls === 0) await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(service.requestGemini({
    model: 'gemma-4-31b-it', feature: 'concurrency', apiKey: 'synthetic-key', body: {}, fetchImpl,
  }), (error) => error.category === 'app_quota_tpm');
  assert.equal(countCalls, 2);
  assert.equal(generationCalls, 1);
  assert.equal(storage.usage.length, 1);
  assert.equal(storage.usage[0].inputTokens, 8256);
  releaseGeneration();
  await first;
});

test('fails closed when Gemini cannot provide a token count and sends no generation request', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({ storage, sleep: async () => {} });
  let generationCalls = 0;
  await assert.rejects(service.requestGemini({
    model: 'gemma-4-31b-it', feature: 'token-count-failure', apiKey: 'synthetic-key', body: {},
    fetchImpl: async (url) => {
      if (String(url).endsWith(':countTokens')) return new Response('{}', { status: 503 });
      generationCalls += 1;
      return new Response('{}', { status: 200 });
    },
  }), (error) => error.category === 'budget_unavailable');
  assert.equal(generationCalls, 0);
  assert.equal(storage.usage.length, 0);
});

test('reuses the tokenizer result across a bounded Gemini retry', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({
    storage,
    environment: {
      GEMINI_GEMMA_4_31B_TPM_LIMIT: '1000',
      GEMINI_GEMMA_4_31B_MAX_INPUT_TOKENS: '1000',
    },
    sleep: async () => {},
  });
  let countCalls = 0;
  let generationCalls = 0;
  const result = await service.requestGemini({
    model: 'gemma-4-31b-it', feature: 'token-count-retry', apiKey: 'synthetic-key', body: {}, maxRetries: 1,
    fetchImpl: async (url) => {
      if (String(url).endsWith(':countTokens')) {
        countCalls += 1;
        return new Response(JSON.stringify({ totalTokens: 100 }), { status: 200 });
      }
      generationCalls += 1;
      if (generationCalls === 1) return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE' } }), { status: 503 });
      return new Response(JSON.stringify({ candidates: [] }), { status: 200 });
    },
  });
  assert.deepEqual(result.payload, { candidates: [] });
  assert.equal(countCalls, 1);
  assert.equal(generationCalls, 2);
  assert.equal(storage.usage.length, 2);
});

test('rejects a tokenizer count above the configured input ceiling before generation or reservation', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({
    storage,
    environment: {
      GEMINI_GEMMA_4_31B_TPM_LIMIT: '1000',
      GEMINI_GEMMA_4_31B_MAX_INPUT_TOKENS: '512',
    },
    sleep: async () => {},
  });
  let generationCalls = 0;
  await assert.rejects(service.requestGemini({
    model: 'gemma-4-31b-it', feature: 'input-limit', apiKey: 'synthetic-key', body: {},
    fetchImpl: async (url) => {
      if (String(url).endsWith(':countTokens')) return new Response(JSON.stringify({ totalTokens: 257 }), { status: 200 });
      generationCalls += 1;
      return new Response('{}', { status: 200 });
    },
  }), (error) => error.category === 'app_quota_tpm');
  assert.equal(generationCalls, 0);
  assert.equal(storage.usage.length, 0);
});

test('records actual Gemini prompt tokens and blocks the next request at the model TPM budget', async () => {
  const storage = makeStorage();
  const environment = {
    GEMINI_GEMMA_4_31B_TPM_LIMIT: '512',
    GEMINI_GEMMA_4_31B_MAX_INPUT_TOKENS: '512',
    GEMINI_GEMMA_4_31B_MAX_OUTPUT_TOKENS: '100',
  };
  const service = createAiGovernanceService({ storage, environment, sleep: async () => {} });
  let generationFetches = 0;
  let countFetches = 0;
  let generationConfig;
  await service.requestGemini({
    model: 'gemma-4-31b-it', feature: 'profit_analysis', apiKey: 'test-key', body: {},
    fetchImpl: async (url, options) => {
      if (String(url).endsWith(':countTokens')) {
        countFetches += 1;
        return new Response(JSON.stringify({ totalTokens: 256 }), { status: 200 });
      }
      generationFetches += 1;
      generationConfig = JSON.parse(options.body).generationConfig;
      assert.equal(storage.usage[0].inputTokens, 512);
      return new Response(JSON.stringify({ usageMetadata: { promptTokenCount: 512, candidatesTokenCount: 2 }, candidates: [{ content: { parts: [{ text: '{}' }] } }] }), { status: 200 });
    },
  });
  assert.equal(storage.usage[0].inputTokens, 512);
  assert.equal(generationConfig.maxOutputTokens, 100);

  await assert.rejects(service.requestGemini({
    model: 'gemma-4-31b-it', feature: 'profit_analysis', apiKey: 'test-key', body: {},
    fetchImpl: async (url) => {
      if (String(url).endsWith(':countTokens')) return new Response(JSON.stringify({ totalTokens: 256 }), { status: 200 });
      generationFetches += 1;
      throw new Error('must not generate after TPM cap');
    },
  }), (error) => error.category === 'app_quota_tpm');
  assert.equal(generationFetches, 1);
  assert.equal(countFetches, 1);
});

test('resets Gemma daily reservations at midnight Pacific instead of after a rolling 24 hours', async () => {
  const storage = makeStorage();
  const previousProjectDay = Date.parse('2026-12-02T07:59:59Z');
  const now = Date.parse('2026-12-02T08:00:01Z');
  storage.usage.push({ id: 1, model: 'gemma-4-31b-it', feature: 'feed', at: previousProjectDay, inputTokens: 0, status: 'success' });
  const service = createAiGovernanceService({
    storage,
    now: () => now,
    environment: { GEMINI_GEMMA_4_31B_RPD_LIMIT: '1' },
    sleep: async () => {},
  });
  let fetches = 0;
  await service.requestGemini({
    model: 'gemma-4-31b-it', feature: 'feed', apiKey: 'test-key', body: {},
    fetchImpl: async (url) => {
      if (String(url).endsWith(':countTokens')) return new Response(JSON.stringify({ totalTokens: 0 }), { status: 200 });
      fetches += 1;
      return new Response(JSON.stringify({ candidates: [] }), { status: 200 });
    },
  });
  assert.equal(fetches, 1);
  assert.equal(storage.usage.length, 2);
});

test('caps Gemini retry attempts even when a caller requests an excessive retry count', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({ storage, sleep: async () => {} });
  let fetches = 0;
  await assert.rejects(service.requestGemini({
    model: 'gemini-3.8-flash', feature: 'feed', apiKey: 'test-key', body: {}, maxRetries: 99,
    fetchImpl: async () => {
      fetches += 1;
      return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'temporary overload' } }), { status: 503 });
    },
  }));
  assert.equal(fetches, 2);
  assert.equal(storage.usage.length, 2);
});

test('maps both app safety caps and provider quotas to rate-limit HTTP status', () => {
  assert.equal(getAiErrorHttpStatus('app_quota_daily'), 429);
  assert.equal(getAiErrorHttpStatus('app_quota_rpm'), 429);
  assert.equal(getAiErrorHttpStatus('app_quota_tpm'), 429);
  assert.equal(getAiErrorHttpStatus('quota_daily'), 429);
  assert.equal(getAiErrorHttpStatus('quota_rpm'), 429);
  assert.equal(getAiErrorHttpStatus('budget_unavailable'), 503);
  assert.equal(getAiErrorHttpStatus('fallback_unavailable'), 503);
  assert.equal(getAiErrorHttpStatus('unknown_category'), 502);
});

test('classifies daily quota, temporary rate limit, permission, authentication, and network failures', () => {
  assert.equal(classifyGeminiFailure({ status: 429, payload: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Requests per day quota exceeded' } } }).category, 'quota_daily');
  assert.equal(classifyGeminiFailure({ status: 429, payload: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Requests per minute quota exceeded' } } }).category, 'quota_rpm');
  assert.equal(classifyGeminiFailure({ status: 429, payload: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Tokens per minute quota exceeded' } } }).category, 'quota_tpm');
  assert.equal(classifyGeminiFailure({ status: 403, payload: { error: { status: 'PERMISSION_DENIED', message: 'Forbidden' } } }).category, 'permission');
  assert.equal(classifyGeminiFailure({ status: 401, payload: { error: { status: 'UNAUTHENTICATED', message: 'Invalid API key' } } }).category, 'authentication');
  assert.equal(classifyGeminiFailure({ error: new TypeError('network down') }).category, 'network');
  assert.equal(classifyGeminiFailure({ error: Object.assign(new Error('request timed out'), { name: 'TimeoutError' }) }).category, 'timeout');
  assert.equal(classifyGeminiFailure({ error: Object.assign(new Error('caller stopped'), { name: 'AbortError' }) }).category, 'cancelled');
});

test('uses provider-neutral text for generic AI provider and quota failures', () => {
  const providerError = new AiGovernanceError('provider_error');
  const quotaError = new AiGovernanceError('quota_unknown');
  assert.equal(providerError.message, 'An AI provider rejected the request. Check the sanitized backend error log.');
  assert.equal(quotaError.message, 'AI provider quota is exhausted or unavailable. No automatic retry was made.');
});

test('retries schema-invalid Gemini output before accepting a valid structured response', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({ storage, sleep: async () => {}, random: () => 0 });
  let calls = 0;
  const result = await service.requestGemini({
    model: 'gemini-3.8-flash',
    feature: 'structured-test',
    apiKey: 'synthetic-key',
    body: { contents: [{ role: 'user', parts: [{ text: 'test' }] }] },
    maxRetries: 1,
    validateResponse: (value) => value?.analysis === 'complete',
    fetchImpl: async () => {
      calls += 1;
      const text = calls === 1 ? '{"analysis":"partial"}' : '{"analysis":"complete"}';
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.payload.candidates[0].content.parts[0].text, '{"analysis":"complete"}');
  assert.deepEqual(storage.usage.map((entry) => entry.status), ['failed', 'success']);
});

test('downgrades unsupported Gemini structured output once and preserves JSON validation', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({ storage, sleep: async () => {} });
  const requests = [];
  const result = await service.requestGemini({
    model: 'gemma-4-31b-it',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    feature: 'structured-test',
    apiKey: 'synthetic-key',
    body: {
      contents: [{ role: 'user', parts: [{ text: 'return JSON' }] }],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: { type: 'object' }, temperature: 0.2 },
    },
    maxRetries: 0,
    validateResponse: (value) => value?.analysis === 'complete',
    fetchImpl: async (url, options) => {
      if (String(url).endsWith(':countTokens')) return new Response(JSON.stringify({ totalTokens: 100 }), { status: 200 });
      requests.push({ url: String(url), body: JSON.parse(options.body) });
      assert.equal(storage.usage.at(-1).inputTokens, requests.length === 1 ? 373 : 356);
      if (requests.length === 1) return new Response(JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'responseJsonSchema is not supported for this model' } }), { status: 400 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"analysis":"complete"}' }] } }] }), { status: 200 });
    },
  });
  assert.equal(result.payload.candidates[0].content.parts[0].text, '{"analysis":"complete"}');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemma-4-31b-it:generateContent');
  assert.deepEqual(requests[1].body.generationConfig, { temperature: 0.2, maxOutputTokens: 32_768 });
  assert.deepEqual(storage.usage.map((entry) => entry.status), ['failed', 'success']);
});

test('persists successful analysis for 24 hours and invalidates it when source input changes', async () => {
  const storage = makeStorage();
  let now = 1_000_000;
  let calls = 0;
  const service = createAiGovernanceService({ storage, now: () => now, sleep: async () => {} });
  const first = await service.runAnalysis({
    ownerId: 'user-1', feature: 'feed', model: 'gemini-3.5-flash-lite', cacheScope: 'batch-A:1w', sourceData: { history: [1, 2] },
    generate: async () => { calls += 1; return { success: true, analysis: 'stable', generatedAt: new Date(now).toISOString() }; },
  });
  assert.equal(first.cacheMetadata.state, 'generated');
  assert.equal(Date.parse(first.cacheMetadata.expiresAt) - now, 86_400_000);

  now += 60_000;
  const hit = await service.runAnalysis({
    ownerId: 'user-1', feature: 'feed', model: 'gemini-3.5-flash-lite', cacheScope: 'batch-A:1w', sourceData: { history: [1, 2] },
    generate: async () => { calls += 1; return { success: true, analysis: 'must not run' }; },
  });
  assert.equal(hit.cacheMetadata.state, 'hit');
  assert.equal(hit.analysis, 'stable');
  assert.equal(calls, 1);

  const changed = await service.runAnalysis({
    ownerId: 'user-1', feature: 'feed', model: 'gemini-3.5-flash-lite', cacheScope: 'batch-A:1w', sourceData: { history: [1, 2, 3] },
    generate: async () => { calls += 1; return { success: true, analysis: 'changed source' }; },
  });
  assert.equal(changed.analysis, 'changed source');
  assert.equal(changed.cacheMetadata.state, 'generated');
  assert.equal(calls, 2);
});

test('returns the last successful same-source result with its timestamp when generation fails', async () => {
  const storage = makeStorage();
  let now = 1_000_000;
  const service = createAiGovernanceService({ storage, now: () => now, sleep: async () => {} });
  const input = { ownerId: 'user-1', feature: 'profit', model: 'gemini-3.5-flash-lite', cacheScope: '2026-01:all', sourceData: { costs: 20 } };
  const first = await service.runAnalysis({ ...input, generate: async () => ({ success: true, analysis: 'saved analysis' }) });
  now += 86_400_001;
  const fallback = await service.runAnalysis({ ...input, generate: async () => { const error = new Error('provider details must not leak'); error.category = 'quota_daily'; throw error; } });
  assert.equal(fallback.analysis, 'saved analysis');
  assert.equal(fallback.generatedAt, first.generatedAt);
  assert.equal(fallback.cacheMetadata.state, 'stale-fallback');
  assert.equal(fallback.cacheMetadata.error.category, 'quota_daily');
  assert.equal(JSON.stringify(fallback).includes('provider details must not leak'), false);
});

test('deduplicates simultaneous identical source requests', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({ storage, sleep: async () => {} });
  let calls = 0;
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const input = { ownerId: 'user-1', feature: 'expense', model: 'gemini-3.5-flash-lite', cacheScope: '2026-01:all', sourceData: { total: 20 } };
  const generate = async () => { calls += 1; await pending; return { success: true, analysis: 'one result' }; };
  const first = service.runAnalysis({ ...input, generate });
  const second = service.runAnalysis({ ...input, generate });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  finish();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.analysis, 'one result');
  assert.equal(b.analysis, 'one result');
});

test('does not reuse an in-flight result after source data changes', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({ storage, sleep: async () => {} });
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const base = { ownerId: 'user-1', feature: 'feed', model: 'gemini-3.5-flash-lite', cacheScope: 'batch-A:1w' };
  const first = service.runAnalysis({ ...base, sourceData: { history: [1] }, generate: async () => { await pending; return { success: true, analysis: 'old source' }; } });
  await new Promise((resolve) => setImmediate(resolve));
  const second = service.runAnalysis({ ...base, sourceData: { history: [1, 2] }, generate: async () => ({ success: true, analysis: 'new source' }) });
  finish();
  const [oldResult, newResult] = await Promise.all([first, second]);
  assert.equal(oldResult.analysis, 'old source');
  assert.equal(newResult.analysis, 'new source');
});

test('shares the persistent lock across service instances for identical source data', async () => {
  const storage = makeStorage();
  const options = { storage, sleep: () => new Promise((resolve) => setImmediate(resolve)) };
  const firstService = createAiGovernanceService(options);
  const secondService = createAiGovernanceService(options);
  let calls = 0;
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const input = { ownerId: 'user-1', feature: 'expense', model: 'gemini-3.5-flash-lite', cacheScope: 'scope-1', sourceData: { total: 44 } };
  const first = firstService.runAnalysis({ ...input, generate: async () => { calls += 1; await pending; return { success: true, analysis: 'shared result' }; } });
  await new Promise((resolve) => setImmediate(resolve));
  const second = secondService.runAnalysis({ ...input, generate: async () => { calls += 1; return { success: true, analysis: 'duplicate result' }; } });
  finish();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(firstResult.analysis, 'shared result');
  assert.equal(secondResult.analysis, 'shared result');
});

test('blocks at the explicit app daily budget without calling Gemini and labels it as an app cap', async () => {
  const storage = makeStorage();
  const now = 1_000_000;
  const model = 'gemini-3.8-flash';
  const budget = getGeminiModelBudget(model);
  for (let i = 0; i < budget.daily; i += 1) storage.usage.push({ model, at: now, status: 'success' });
  const service = createAiGovernanceService({ storage, now: () => now, sleep: async () => {} });
  let fetches = 0;
  await assert.rejects(service.requestGemini({
    model, feature: 'profit_analysis', apiKey: 'test-key', body: {},
    fetchImpl: async () => { fetches += 1; throw new Error('must not call'); },
  }), (error) => error.category === 'app_quota_daily');
  assert.equal(fetches, 0);
});

test('backs off once for a temporary RPM response but never retries a daily quota response', async () => {
  const storage = makeStorage();
  const waits = [];
  const service = createAiGovernanceService({ storage, sleep: async (ms) => waits.push(ms), random: () => 0 });
  let fetches = 0;
  const result = await service.requestGemini({
    model: 'gemini-3.5-flash-lite', feature: 'feed', apiKey: 'test-key', body: {},
    fetchImpl: async () => {
      fetches += 1;
      if (fetches === 1) return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'per minute quota exceeded' } }), { status: 429 });
      return new Response(JSON.stringify({ candidates: [] }), { status: 200 });
    },
  });
  assert.deepEqual(result.payload, { candidates: [] });
  assert.equal(fetches, 2);
  assert.equal(waits.length, 1);

  const dailyStorage = makeStorage();
  const dailyService = createAiGovernanceService({ storage: dailyStorage, sleep: async () => {} });
  let dailyFetches = 0;
  await assert.rejects(dailyService.requestGemini({
    model: 'gemini-3.5-flash-lite', feature: 'feed', apiKey: 'test-key', body: {},
    fetchImpl: async () => {
      dailyFetches += 1;
      return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'per day quota exceeded' } }), { status: 429 });
    },
  }), (error) => error.category === 'quota_daily');
  assert.equal(dailyFetches, 1);
});

test('retries one transient Gemini 503 with backoff and records both attempts', async () => {
  const storage = makeStorage();
  const waits = [];
  const service = createAiGovernanceService({ storage, sleep: async (ms) => waits.push(ms), random: () => 0 });
  let attempts = 0;
  const result = await service.requestGemini({
    model: 'gemini-3.8-flash', feature: 'profit_analysis', apiKey: 'test-key', body: {}, maxRetries: 1,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'temporary overload' } }), { status: 503 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }), { status: 200 });
    },
  });
  assert.equal(result.payload.candidates.length, 1);
  assert.equal(attempts, 2);
  assert.equal(waits.length, 1);
  assert.deepEqual(storage.usage.map((row) => row.status), ['failed', 'success']);
});

test('retries one provider timeout unless the caller cancelled the request', async () => {
  const storage = makeStorage();
  const waits = [];
  const service = createAiGovernanceService({ storage, sleep: async (ms) => waits.push(ms), random: () => 0 });
  let attempts = 0;
  const result = await service.requestGemini({
    model: 'gemini-3.8-flash', feature: 'profit_analysis', apiKey: 'test-key', body: {}, maxRetries: 1,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('request timeout'), { name: 'TimeoutError' });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }), { status: 200 });
    },
  });

  assert.equal(result.payload.candidates.length, 1);
  assert.equal(attempts, 2);
  assert.equal(waits.length, 1);
  assert.deepEqual(storage.usage.map((row) => row.status), ['failed', 'success']);

  const cancelled = new AbortController();
  cancelled.abort();
  let cancelledAttempts = 0;
  await assert.rejects(service.requestGemini({
    model: 'gemini-3.8-flash', feature: 'profit_analysis', apiKey: 'test-key', body: {}, maxRetries: 1, signal: cancelled.signal,
    fetchImpl: async () => { cancelledAttempts += 1; throw Object.assign(new Error('request aborted'), { name: 'AbortError' }); },
  }), (error) => error.category === 'cancelled');
  assert.equal(cancelledAttempts, 0);
});

test('does not retry before a provider Retry-After that exceeds the bounded wait', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({ storage, sleep: async () => {} });
  let fetches = 0;
  await assert.rejects(service.requestGemini({
    model: 'gemini-3.5-flash-lite', feature: 'feed', apiKey: 'test-key', body: {},
    fetchImpl: async () => {
      fetches += 1;
      return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'per minute quota exceeded' } }), {
        status: 429,
        headers: { 'retry-after': '90' },
      });
    },
  }), (error) => error.category === 'quota_rpm' && error.retryAfterSeconds === 90);
  assert.equal(fetches, 1);
});

test('usage logs omit API keys and analytical prompt contents', async () => {
  const storage = makeStorage();
  const logged = [];
  const logger = Object.fromEntries(['info', 'warn', 'error'].map((level) => [level, (value) => logged.push(value)]));
  const service = createAiGovernanceService({ storage, logger });
  await service.requestGemini({
    model: 'gemini-3.5-flash-lite', feature: 'expense', apiKey: 'secret-api-key', body: { prompt: 'private farmer data' },
    fetchImpl: async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 }),
  });
  const logs = logged.join('\n');
  assert.equal(logs.includes('secret-api-key'), false);
  assert.equal(logs.includes('private farmer data'), false);
});

test('26B uses bounded prompt JSON, reserves tokens and ignores thought parts', async () => {
  const storage = makeStorage();
  const service = createAiGovernanceService({ storage });
  const result = await service.requestGemini({ model: 'gemma-4-26b-a4b-it', feature: 'profit_analysis', apiKey: 'test-key', maxRetries: 0,
    body: { contents: [{parts:[{text:'Return JSON'}]}], generationConfig: {responseMimeType:'application/json',responseJsonSchema:{type:'object'},thinkingConfig:{thinkingLevel:'MINIMAL'},maxOutputTokens:32768} },
    validateResponse: value => value.analysis === 'complete',
    fetchImpl: async (url, options) => {
      if (url.endsWith(':countTokens')) return new Response(JSON.stringify({totalTokens:100}));
      assert.deepEqual(JSON.parse(options.body).generationConfig,{maxOutputTokens:4096});
      assert.equal(storage.usage.at(-1).inputTokens,356);
      return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'reasoning',thought:true},{text:'{"analysis":"complete"}'}]}}]}));
    }
  });
  assert.ok(result.payload);
});
