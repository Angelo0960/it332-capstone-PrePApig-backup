import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createAiProviderService,
  getAiProviderConfig,
  getAiProviderCacheModel,
  classifyOpenRouterFailure,
  parseStructuredJson,
} from '../services/aiProviderService.js';

const baseEnvironment = {
  AI_PROVIDER: 'openrouter',
  OPENROUTER_API_KEY: 'synthetic-openrouter-secret',
  OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
  OPENROUTER_MODEL: '@preset/prep-a-pig',
  AI_FALLBACK_PROVIDER: 'gemini',
  GEMINI_API_KEY: 'synthetic-gemini-secret',
  GEMINI_MODEL: 'gemma-4-31b-it',
  GEMINI_API_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta',
  AI_REQUEST_TIMEOUT_MS: '5000',
  AI_MAX_RETRIES: '2',
  AI_RETRY_BASE_DELAY_MS: '100',
};

const okRouterResponse = (model = 'resolved/provider-model') => new Response(JSON.stringify({
  id: 'gen-test',
  model,
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{"analysis":"verified"}' } }],
  usage: { prompt_tokens: 12, completion_tokens: 8 },
}), { status: 200, headers: { 'content-type': 'application/json' } });

const geminiResponse = (text = '{"analysis":"fallback"}') => ({ payload: {
  modelVersion: 'gemma-4-31b-it',
  candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }],
} });

const makeService = (environment = baseEnvironment, overrides = {}) => createAiProviderService({
  getEnvironment: () => ({ ...environment }),
  sleep: async () => {},
  random: () => 0,
  logger: { info() {}, warn() {}, error() {} },
  ...overrides,
});

const requestArgs = (overrides = {}) => ({
  feature: 'test_feature',
  model: undefined,
  body: {
    contents: [{ role: 'user', parts: [{ text: 'verified farm data only' }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
  },
  ...overrides,
});

test('defaults to the exact OpenRouter preset with Gemma fallback configured', () => {
  assert.deepEqual(getAiProviderConfig({}), {
    provider: 'openrouter',
    fallbackProvider: 'gemini',
    openRouterModel: '@preset/prep-a-pig',
    openRouterBaseUrl: 'https://openrouter.ai/api/v1',
    geminiModel: 'gemma-4-31b-it',
    geminiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    hasOpenRouterKey: false,
    hasGeminiKey: false,
  });
  assert.deepEqual(getAiProviderConfig(baseEnvironment), {
    provider: 'openrouter',
    fallbackProvider: 'gemini',
    openRouterModel: '@preset/prep-a-pig',
    openRouterBaseUrl: 'https://openrouter.ai/api/v1',
    geminiModel: 'gemma-4-31b-it',
    geminiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    hasOpenRouterKey: true,
    hasGeminiKey: true,
  });
  assert.equal(getAiProviderCacheModel(baseEnvironment), 'openrouter:@preset/prep-a-pig|fallback=gemini:gemma-4-31b-it');
  assert.equal(getAiProviderCacheModel({ ...baseEnvironment, OPENROUTER_MODEL: '@preset/other' }).includes('@preset/other'), true);
  assert.equal(getAiProviderCacheModel({ ...baseEnvironment, GEMINI_MODEL: 'gemma-4-27b-it' }).endsWith('gemini:gemma-4-27b-it'), true);
  assert.equal(getAiProviderConfig({ ...baseEnvironment, AI_FALLBACK_PROVIDER: 'none' }).fallbackProvider, null);
  assert.equal(getAiProviderConfig({ ...baseEnvironment, AI_FALLBACK_PROVIDER: '' }).fallbackProvider, 'gemini');
  assert.equal(getAiProviderConfig({ ...baseEnvironment, GEMINI_API_BASE_URL: 'https://evil.example/v1beta' }).geminiBaseUrl, 'https://generativelanguage.googleapis.com/v1beta');
});

test('serializes a Chat Completions request to the exact endpoint and preserves preset-managed settings', async () => {
  let captured;
  let geminiCalls = 0;
  const service = makeService(baseEnvironment, { requestGemini: async () => { geminiCalls += 1; return geminiResponse(); } });
  const result = await service.request(requestArgs({
    openRouterOptions: { tools: [{ type: 'openrouter:web_search' }], provider: { max_price: { prompt: 99, completion: 99 } } },
    fetchImpl: async (url, options) => {
      captured = { url: String(url), headers: options.headers, body: JSON.parse(options.body), signal: options.signal };
      return okRouterResponse();
    },
  }));

  assert.equal(captured.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(captured.headers.Authorization, 'Bearer synthetic-openrouter-secret');
  assert.equal(captured.body.model, '@preset/prep-a-pig');
  assert.equal(captured.body.messages[0].content, 'verified farm data only');
  assert.match(captured.body.messages.at(-1).content, /Return only one valid JSON object/);
  assert.equal(Object.hasOwn(captured.body, 'response_format'), false);
  assert.deepEqual(captured.body.provider, { max_price: { prompt: 0, completion: 0 }, require_parameters: false });
  assert.equal(Object.hasOwn(captured.body, 'tools'), false);
  assert.equal(captured.body.stream, false);
  assert.equal(Object.hasOwn(captured.body, 'temperature'), false);
  assert.equal(Object.hasOwn(captured.body, 'max_tokens'), false);
  assert.equal(result.provider, 'openrouter');
  assert.equal(geminiCalls, 0);
  assert.equal(result.model, 'resolved/provider-model');
  assert.equal(result.payload.candidates[0].content.parts[0].text, '{"analysis":"verified"}');
  assert.equal(result.latencyMs >= 0, true);
});

test('uses Gemini as a directly selected primary provider without re-entering fallback', async () => {
  let received;
  let openRouterCalls = 0;
  let geminiCalls = 0;
  const service = makeService({ ...baseEnvironment, AI_PROVIDER: 'gemini', GEMINI_MAX_RETRIES: '0' }, {
    requestGemini: async (options) => { geminiCalls += 1; received = options; return geminiResponse(); },
  });
  const result = await service.request(requestArgs({
    fetchImpl: async () => { openRouterCalls += 1; throw new Error('OpenRouter must not be called'); },
  }));
  assert.equal(openRouterCalls, 0);
  assert.equal(received.model, 'gemma-4-31b-it');
  assert.equal(received.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(received.retryBaseDelayMs, 100);
  assert.equal(received.maxRetries, 0);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.fallbackReason, null);
  assert.equal(geminiCalls, 1);
});

test('uses prompt-based JSON for schema-backed OpenRouter calls and validates the result in-app', async () => {
  let requestBody;
  const service = makeService();
  await service.request(requestArgs({
    body: {
      contents: [{ role: 'user', parts: [{ text: 'structured prompt' }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: {
          type: 'object',
          properties: { summary: { type: 'string' }, items: { type: 'array', items: { type: 'string' } } },
          required: ['summary', 'items'],
        },
      },
    },
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return okRouterResponse('resolved/schema-model');
    },
  }));
  assert.equal(Object.hasOwn(requestBody, 'response_format'), false);
  assert.match(requestBody.messages.at(-1).content, /Required JSON schema:.*"summary"/s);
  assert.deepEqual(requestBody.provider, { max_price: { prompt: 0, completion: 0 }, require_parameters: false });
});

test('uses prompt-based JSON without a second OpenRouter request for schema-backed calls', async () => {
  const requests = [];
  let validatedResponse;
  const service = makeService();
  const result = await service.request(requestArgs({
    body: {
      contents: [{ role: 'user', parts: [{ text: 'structured prompt' }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: { type: 'object', properties: { analysis: { type: 'string' } }, required: ['analysis'] },
      },
    },
    validateResponse: (value) => {
      validatedResponse = value;
      return typeof value?.analysis === 'string';
    },
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return okRouterResponse();
    },
  }));

  assert.equal(requests.length, 1);
  assert.equal(Object.hasOwn(requests[0], 'response_format'), false);
  assert.match(requests[0].messages.at(-1).content, /Required JSON schema/);
  assert.deepEqual(requests[0].provider, { max_price: { prompt: 0, completion: 0 }, require_parameters: false });
  assert.equal(requests[0].model, '@preset/prep-a-pig');
  assert.deepEqual(validatedResponse, { analysis: 'verified' });
  assert.equal(result.payload.candidates[0].content.parts[0].text, '{"analysis":"verified"}');
});

test('rejects fallback JSON that fails the feature response validator', async () => {
  let calls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async () => geminiResponse('{"analysis":42}'),
  });
  await assert.rejects(service.request(requestArgs({
    body: {
      contents: [{ role: 'user', parts: [{ text: 'structured prompt' }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: { type: 'object', properties: { analysis: { type: 'string' } }, required: ['analysis'] },
      },
    },
    validateResponse: (value) => typeof value?.analysis === 'string',
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: 'No endpoints found that can handle the requested parameters', code: 404 } }), { status: 404 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"analysis":42}' } }] }), { status: 200 });
    },
  })), (error) => error.category === 'fallback_unavailable');
  assert.equal(calls, 1);
});

test('falls back after one OpenRouter response with malformed JSON', async () => {
  let calls = 0;
  let fallbackCalls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async () => { fallbackCalls += 1; return geminiResponse(); },
  });
  const result = await service.request(requestArgs({
    validateResponse: (value) => value?.analysis === 'fallback',
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'not valid JSON' } }] }), { status: 200 });
    },
  }));
  assert.equal(calls, 1);
  assert.equal(fallbackCalls, 1);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.fallbackReason, 'invalid_json');
});

test('falls back after one schema-invalid OpenRouter response', async () => {
  let openRouterCalls = 0;
  let fallbackCalls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async () => { fallbackCalls += 1; return geminiResponse('{"analysis":"valid fallback"}'); },
  });
  const result = await service.request(requestArgs({
    validateResponse: (value) => value?.analysis === 'valid fallback',
    fetchImpl: async () => {
      openRouterCalls += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"analysis":"partial"}' } }] }), { status: 200 });
    },
  }));
  assert.equal(openRouterCalls, 1);
  assert.equal(fallbackCalls, 1);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.fallbackReason, 'schema_validation');
});

test('classifies documented OpenRouter HTTP failures without exposing upstream text', () => {
  const cases = [
    [400, 'invalid_request'], [401, 'authentication'], [402, 'billing'],
    [403, 'permission'], [404, 'provider_not_found'], [429, 'quota_rpm'],
    [500, 'provider_error'], [503, 'provider_error'],
  ];
  for (const [status, expected] of cases) {
    assert.equal(classifyOpenRouterFailure({ status, payload: { error: { message: 'private upstream detail' } } }).category, expected);
  }
  assert.equal(classifyOpenRouterFailure({ error: new TypeError('socket detail') }).category, 'network');
  assert.equal(classifyOpenRouterFailure({ error: Object.assign(new Error('aborted'), { name: 'AbortError' }) }).category, 'cancelled');
  assert.equal(classifyOpenRouterFailure({ status: 402, payload: { error: { message: 'in flight budget exhausted' } } }).retryable, false);
  assert.equal(classifyOpenRouterFailure({ status: 400 }).retryable, false);
});

test('parses fenced JSON and preserves UTF-8 without accepting truncated content', () => {
  assert.deepEqual(parseStructuredJson('```json\n{"analysis":"Pagsusuri: 🐖 é"}\n```'), { analysis: 'Pagsusuri: 🐖 é' });
  assert.equal(parseStructuredJson('{"analysis":"unfinished"'), null);
  assert.equal(parseStructuredJson('   '), null);
});

test('falls back for OpenRouter authentication, billing, permission, and model-unavailable failures', async () => {
  for (const status of [401, 402, 403, 404]) {
    let openRouterCalls = 0;
    let geminiCalls = 0;
    const service = makeService(baseEnvironment, {
      requestGemini: async () => { geminiCalls += 1; return geminiResponse(); },
    });
    const result = await service.request(requestArgs({
      fetchImpl: async () => {
        openRouterCalls += 1;
        return new Response(JSON.stringify({ error: { message: 'request rejected' } }), { status });
      },
    }));
    assert.equal(openRouterCalls, 1);
    assert.equal(geminiCalls, 1);
    assert.equal(result.provider, 'gemini');
  }
});

test('falls back once for OpenRouter rate limits and server errors without retrying', async () => {
  for (const status of [429, 500, 503]) {
    let openRouterCalls = 0;
    let geminiCalls = 0;
    const service = makeService(baseEnvironment, {
      requestGemini: async () => { geminiCalls += 1; return geminiResponse(); },
    });
    const result = await service.request(requestArgs({
      fetchImpl: async () => {
        openRouterCalls += 1;
        return new Response(JSON.stringify({ error: { message: 'provider unavailable' } }), { status });
      },
    }));
    assert.equal(openRouterCalls, 1);
    assert.equal(geminiCalls, 1);
    assert.equal(result.provider, 'gemini');
  }
});

test('falls back after one OpenRouter network failure', async () => {
  let openRouterCalls = 0;
  let geminiCalls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async () => { geminiCalls += 1; return geminiResponse(); },
  });
  const result = await service.request(requestArgs({
    fetchImpl: async () => { openRouterCalls += 1; throw new TypeError('private socket failure'); },
  }));
  assert.equal(openRouterCalls, 1);
  assert.equal(geminiCalls, 1);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.fallbackReason, 'network');
});

test('respects OpenRouter 429 and falls back to Gemini without retrying the rate-limited request', async () => {
  const delays = [];
  let geminiCalls = 0;
  const service = makeService(baseEnvironment, {
    sleep: async (ms) => delays.push(ms),
    requestGemini: async () => { geminiCalls += 1; return geminiResponse(); },
  });
  let calls = 0;
  const result = await service.request(requestArgs({
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429, headers: { 'retry-after': '0.05' } });
    },
  }));
  assert.equal(calls, 1);
  assert.equal(delays.length, 0);
  assert.equal(geminiCalls, 1);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.fallbackReason, 'quota_rpm');
});

test('falls back to Gemini after one OpenRouter timeout', async () => {
  let openRouterCalls = 0;
  let fallbackCalls = 0;
  const service = makeService({ ...baseEnvironment, AI_TOTAL_TIMEOUT_MS: '2000' }, {
    requestGemini: async () => { fallbackCalls += 1; return geminiResponse(); },
  });
  const result = await service.request(requestArgs({
    timeoutMs: 5,
    fetchImpl: async (_url, { signal }) => {
      openRouterCalls += 1;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          const error = new Error('synthetic timeout');
          error.name = 'AbortError';
          reject(error);
        }, { once: true });
      });
    },
  }));
  assert.equal(openRouterCalls, 1);
  assert.equal(fallbackCalls, 1);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.fallbackReason, 'timeout');
});

test('billing restriction invokes exactly one Gemini fallback after OpenRouter is rejected', async () => {
  let geminiRequest;
  let openRouterCalls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async (options) => { geminiRequest = options; return geminiResponse(); },
  });
  const result = await service.request(requestArgs({
    fetchImpl: async () => { openRouterCalls += 1; return new Response(JSON.stringify({ error: { message: 'Insufficient credits' } }), { status: 402 }); },
  }));
  assert.equal(openRouterCalls, 1);
  assert.equal(geminiRequest.model, 'gemma-4-31b-it');
  assert.equal(result.provider, 'gemini');
  assert.equal(result.fallbackReason, 'billing');
});

test('missing OpenRouter credentials use configured Gemini fallback without an unauthenticated request', async () => {
  let fetchCalls = 0;
  let geminiCalls = 0;
  const service = makeService({ ...baseEnvironment, OPENROUTER_API_KEY: '' }, {
    requestGemini: async () => { geminiCalls += 1; return geminiResponse(); },
  });
  const result = await service.request(requestArgs({ fetchImpl: async () => { fetchCalls += 1; throw new Error('must not call'); } }));
  assert.equal(fetchCalls, 0);
  assert.equal(geminiCalls, 1);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.fallbackReason, 'not_configured');
});

test('does not retry invalid requests or transfer their context to Gemini', async () => {
  let calls = 0;
  let fallbackCalls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async () => { fallbackCalls += 1; return geminiResponse(); },
  });
  await assert.rejects(service.request(requestArgs({
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { message: 'invalid schema' } }), { status: 400 });
    },
  })), (error) => error.category === 'invalid_request');
  assert.equal(calls, 1);
  assert.equal(fallbackCalls, 0);
});

test('uses one Gemini fallback after an OpenRouter 503 and does not retry the failure', async () => {
  let openRouterCalls = 0;
  let geminiCalls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async (options) => {
      geminiCalls += 1;
      assert.equal(options.maxRetries, 0);
      return geminiResponse();
    },
  });
  const result = await service.request(requestArgs({
    maxRetries: 2,
    fetchImpl: async () => {
      openRouterCalls += 1;
      return new Response('upstream unavailable', { status: 503, headers: { 'content-type': 'text/plain' } });
    },
  }));
  assert.equal(openRouterCalls, 1);
  assert.equal(geminiCalls, 1);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.fallbackReason, 'provider_error');
});

test('rejects empty successful responses without retrying or exposing upstream text', async () => {
  const noTextService = makeService({ ...baseEnvironment, AI_FALLBACK_PROVIDER: 'none' }, {
    requestGemini: async () => { throw new Error('must not call'); },
  });
  await assert.rejects(noTextService.request(requestArgs({
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200 }),
  })), (error) => error.category === 'empty_response' && !error.message.includes('upstream'));
});

test('sanitized logs retain provider model and latency but omit credentials and farm prompts', async () => {
  const entries = [];
  const logger = Object.fromEntries(['info', 'warn', 'error'].map((level) => [level, (message) => entries.push(message)]));
  const service = makeService(baseEnvironment, { logger });
  await service.request(requestArgs({ fetchImpl: async () => okRouterResponse('resolved/model') }));
  const logs = entries.join('\n');
  assert.match(logs, /resolved\/model/);
  assert.match(logs, /latencyMs/);
  assert.equal(logs.includes('synthetic-openrouter-secret'), false);
  assert.equal(logs.includes('synthetic-gemini-secret'), false);
  assert.equal(logs.includes('verified farm data only'), false);
});

test('returns a safe unavailable error and logs both failures when Gemini fallback fails', async () => {
  const entries = [];
  let openRouterCalls = 0;
  let geminiCalls = 0;
  const logger = Object.fromEntries(['info', 'warn', 'error'].map((level) => [level, (message) => entries.push(message)]));
  const service = makeService(baseEnvironment, {
    logger,
    requestGemini: async (options) => {
      geminiCalls += 1;
      assert.equal(options.maxRetries, 0);
      throw Object.assign(new Error('private Gemini detail'), {
        category: 'network', providerStatus: 503, provider: 'gemini', model: 'gemma-4-31b-it',
      });
    },
  });
  await assert.rejects(service.request(requestArgs({
    fetchImpl: async () => { openRouterCalls += 1; return new Response(JSON.stringify({ error: { message: 'private OpenRouter detail' } }), { status: 402 }); },
  })), (error) => error.category === 'fallback_unavailable' && /both configured providers/i.test(error.message));
  assert.equal(openRouterCalls, 1);
  assert.equal(geminiCalls, 1);
  const logs = entries.join('\n');
  assert.match(logs, /ai_provider_fallback_failed/);
  assert.match(logs, /fallbackReason.*billing/);
  assert.match(logs, /validationResult/);
  assert.equal(logs.includes('synthetic-openrouter-secret'), false);
  assert.equal(logs.includes('synthetic-gemini-secret'), false);
  assert.equal(logs.includes('private Gemini detail'), false);
  assert.equal(logs.includes('private OpenRouter detail'), false);
});

test('preserves Gemini token-safety blocks instead of misreporting them as provider failures', async () => {
  const service = makeService(baseEnvironment, {
    requestGemini: async () => { throw Object.assign(new Error('Gemini input-token safety limit'), { category: 'app_quota_tpm', provider: 'gemini' }); },
  });
  await assert.rejects(service.request(requestArgs({
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'temporarily unavailable' } }), { status: 503 }),
  })), (error) => error.category === 'app_quota_tpm');
});

test('caller cancellation aborts OpenRouter without invoking Gemini fallback', async () => {
  const caller = new AbortController();
  let geminiCalls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async () => { geminiCalls += 1; return geminiResponse(); },
  });
  const pending = service.request(requestArgs({
    signal: caller.signal,
    fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      caller.abort(new DOMException('caller stopped', 'AbortError'));
    }),
  }));
  await assert.rejects(pending, (error) => error.category === 'cancelled');
  assert.equal(geminiCalls, 0);
});

test('uses a separate Gemini timeout for fallback while preserving free-only routing', async () => {
  let geminiOptions;
  let routerBody;
  const service = makeService({ ...baseEnvironment, GEMINI_REQUEST_TIMEOUT_MS: '60000' }, {
    requestGemini: async (options) => {
      geminiOptions = options;
      return geminiResponse();
    },
  });
  await service.request(requestArgs({
    fetchImpl: async (_url, options) => {
      routerBody = JSON.parse(options.body);
      return new Response(JSON.stringify({ error: { message: 'No endpoints found that can handle the requested parameters' } }), { status: 404 });
    },
  }));
  assert.equal(geminiOptions.timeoutMs, 60000);
  assert.equal(geminiOptions.maxRetries, 0);
  assert.deepEqual(routerBody.provider, { max_price: { prompt: 0, completion: 0 }, require_parameters: false });
  assert.equal(routerBody.model, '@preset/prep-a-pig');
});

test('503 fallback uses one explicitly configured alternate and skips cooling routes', async () => {
  let routerCalls = 0;
  const models = [];
  let clock = 100000;
  const service = makeService({...baseEnvironment, GEMINI_FREE_FALLBACK_MODELS: 'gemini-3.5-flash-lite'}, {
    now: () => clock,
    requestGemini: async ({model}) => {
      models.push(model);
      if (model === 'gemma-4-31b-it') throw Object.assign(new Error('unavailable'), {category:'network', providerStatus:503});
      return {payload:{...geminiResponse().payload, modelVersion:model}};
    },
  });
  const args = requestArgs({fetchImpl: async () => {routerCalls++; return new Response('{}', {status:429, headers:{'retry-after':'120'}});}});
  assert.equal((await service.request(args)).model, 'gemini-3.5-flash-lite');
  clock += 1000;
  assert.equal((await service.request(args)).model, 'gemini-3.5-flash-lite');
  assert.equal(routerCalls, 1);
  assert.deepEqual(models, ['gemma-4-31b-it','gemini-3.5-flash-lite','gemini-3.5-flash-lite']);
});

test('alternate model never bypasses app quota or invalid output', async () => {
  for (const category of ['app_quota_tpm','schema_validation']) {
    let calls = 0;
    const service = makeService({...baseEnvironment, GEMINI_FREE_FALLBACK_MODELS:'gemini-3.5-flash-lite'}, {
      requestGemini: async () => {calls++; throw Object.assign(new Error(category), {category});},
    });
    await assert.rejects(service.request(requestArgs({fetchImpl:async()=>new Response('{}',{status:429})})));
    assert.equal(calls,1);
  }
});
