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
  GEMINI_MODEL: 'gemini-3.8-flash',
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
  modelVersion: 'gemini-3.8-flash',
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
  model: 'gemini-3.8-flash',
  body: {
    contents: [{ role: 'user', parts: [{ text: 'verified farm data only' }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
  },
  ...overrides,
});

test('defaults to the exact OpenRouter preset and ignores legacy automatic Gemini fallback', () => {
  assert.deepEqual(getAiProviderConfig({}), {
    provider: 'openrouter',
    fallbackProvider: null,
    openRouterModel: '@preset/prep-a-pig',
    openRouterBaseUrl: 'https://openrouter.ai/api/v1',
    hasOpenRouterKey: false,
    hasGeminiKey: false,
  });
  assert.deepEqual(getAiProviderConfig(baseEnvironment), {
    provider: 'openrouter',
    fallbackProvider: null,
    openRouterModel: '@preset/prep-a-pig',
    openRouterBaseUrl: 'https://openrouter.ai/api/v1',
    hasOpenRouterKey: true,
    hasGeminiKey: true,
  });
  assert.equal(getAiProviderCacheModel(baseEnvironment), 'openrouter:@preset/prep-a-pig');
  assert.equal(getAiProviderCacheModel({ ...baseEnvironment, OPENROUTER_MODEL: '@preset/other' }).includes('@preset/other'), true);
});

test('serializes a Chat Completions request to the exact endpoint and preserves preset-managed settings', async () => {
  let captured;
  const service = makeService();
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
  assert.deepEqual(captured.body.messages, [{ role: 'user', content: 'verified farm data only' }]);
  assert.deepEqual(captured.body.response_format, { type: 'json_object' });
  assert.deepEqual(captured.body.provider, { max_price: { prompt: 0, completion: 0 }, require_parameters: true });
  assert.equal(Object.hasOwn(captured.body, 'tools'), false);
  assert.equal(captured.body.stream, false);
  assert.equal(Object.hasOwn(captured.body, 'temperature'), false);
  assert.equal(Object.hasOwn(captured.body, 'max_tokens'), false);
  assert.equal(result.provider, 'openrouter');
  assert.equal(result.model, 'resolved/provider-model');
  assert.equal(result.payload.candidates[0].content.parts[0].text, '{"analysis":"verified"}');
  assert.equal(result.latencyMs >= 0, true);
});

test('uses Gemini as a directly selected primary provider when AI_PROVIDER=gemini', async () => {
  let received;
  let openRouterCalls = 0;
  const service = makeService({ ...baseEnvironment, AI_PROVIDER: 'gemini' }, {
    requestGemini: async (options) => { received = options; return geminiResponse(); },
  });
  const result = await service.request(requestArgs({
    fetchImpl: async () => { openRouterCalls += 1; throw new Error('OpenRouter must not be called'); },
  }));
  assert.equal(openRouterCalls, 0);
  assert.equal(received.model, 'gemini-3.8-flash');
  assert.equal(received.retryBaseDelayMs, 100);
  assert.equal(result.provider, 'gemini');
});

test('translates module JSON schema into strict OpenRouter structured output', async () => {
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
  assert.equal(requestBody.response_format.type, 'json_schema');
  assert.equal(requestBody.response_format.json_schema.strict, true);
  assert.equal(requestBody.response_format.json_schema.name, 'test_feature');
  assert.deepEqual(requestBody.provider, { max_price: { prompt: 0, completion: 0 }, require_parameters: true });
  assert.equal(requestBody.response_format.json_schema.schema.additionalProperties, false);
  assert.deepEqual(requestBody.response_format.json_schema.schema.required, ['summary', 'items']);
});

test('downgrades unsupported strict schema routing to validated JSON mode without relaxing free-price limits', async () => {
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
      return requests.length === 1
        ? new Response(JSON.stringify({ error: { message: 'No endpoints found that can handle the requested parameters', code: 404 } }), { status: 404 })
        : okRouterResponse();
    },
  }));

  assert.equal(requests.length, 2);
  assert.equal(requests[0].response_format.type, 'json_schema');
  assert.equal(requests[0].provider.require_parameters, true);
  assert.deepEqual(requests[1].response_format, { type: 'json_object' });
  assert.equal(Object.hasOwn(requests[1].provider, 'require_parameters'), false);
  assert.deepEqual(requests[1].provider.max_price, { prompt: 0, completion: 0 });
  assert.equal(requests[1].model, '@preset/prep-a-pig');
  assert.deepEqual(validatedResponse, { analysis: 'verified' });
  assert.equal(result.payload.candidates[0].content.parts[0].text, '{"analysis":"verified"}');
});

test('rejects fallback JSON that fails the feature response validator', async () => {
  let calls = 0;
  const service = makeService();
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
  })), (error) => error.category === 'schema_validation');
  assert.equal(calls, 4);
});

test('retries malformed JSON within the bound and never changes providers', async () => {
  let calls = 0;
  let fallbackCalls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async () => { fallbackCalls += 1; return geminiResponse(); },
  });
  await assert.rejects(service.request(requestArgs({
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'not valid JSON' } }] }), { status: 200 });
    },
  })), (error) => error.category === 'invalid_json');
  assert.equal(calls, 3);
  assert.equal(fallbackCalls, 0);
});

test('retries schema-invalid JSON within the bound and never changes providers', async () => {
  let openRouterCalls = 0;
  let fallbackCalls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async () => { fallbackCalls += 1; return geminiResponse(); },
  });
  await assert.rejects(service.request(requestArgs({
    validateResponse: (value) => typeof value?.analysis === 'string' && typeof value?.suggestion === 'string',
    fetchImpl: async () => {
      openRouterCalls += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"analysis":"partial"}' } }] }), { status: 200 });
    },
  })), (error) => error.category === 'schema_validation');
  assert.equal(openRouterCalls, 3);
  assert.equal(fallbackCalls, 0);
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

test('does not retry OpenRouter authentication, billing, permission, or invalid-request failures via Gemini', async () => {
  for (const status of [400, 401, 402, 403, 404]) {
    let openRouterCalls = 0;
    let geminiCalls = 0;
    const service = makeService(baseEnvironment, {
      requestGemini: async () => { geminiCalls += 1; return geminiResponse(); },
    });
    await assert.rejects(service.request(requestArgs({
      fetchImpl: async () => {
        openRouterCalls += 1;
        return new Response(JSON.stringify({ error: { message: 'request rejected' } }), { status });
      },
    })));
    assert.equal(openRouterCalls, 1);
    assert.equal(geminiCalls, 0);
  }
});

test('retries a 429 with bounded backoff and returns the resolved model', async () => {
  const delays = [];
  const service = makeService(baseEnvironment, { sleep: async (ms) => delays.push(ms) });
  let calls = 0;
  const result = await service.request(requestArgs({
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429, headers: { 'retry-after': '0.05' } })
        : okRouterResponse('resolved/second-model');
    },
  }));
  assert.equal(calls, 2);
  assert.equal(delays.length, 1);
  assert.equal(delays[0] <= 5000, true);
  assert.equal(result.model, 'resolved/second-model');
});

test('retries OpenRouter attempt timeouts within the configured bound without Gemini fallback', async () => {
  let openRouterCalls = 0;
  let fallbackCalls = 0;
  const service = makeService({ ...baseEnvironment, AI_TOTAL_TIMEOUT_MS: '2000' }, {
    requestGemini: async () => { fallbackCalls += 1; return geminiResponse(); },
  });
  await assert.rejects(service.request(requestArgs({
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
  })), (error) => error.category === 'timeout');
  assert.equal(openRouterCalls, 3);
  assert.equal(fallbackCalls, 0);
});

test('billing restriction stops after one OpenRouter request without Gemini fallback', async () => {
  let geminiRequest;
  let openRouterCalls = 0;
  const service = makeService(baseEnvironment, {
    requestGemini: async (options) => { geminiRequest = options; return geminiResponse(); },
  });
  await assert.rejects(service.request(requestArgs({
    fetchImpl: async () => { openRouterCalls += 1; return new Response(JSON.stringify({ error: { message: 'Insufficient credits' } }), { status: 402 }); },
  })), (error) => error.category === 'billing');
  assert.equal(openRouterCalls, 1);
  assert.equal(geminiRequest, undefined);
});

test('missing OpenRouter credentials fail without an unauthenticated request or Gemini transfer', async () => {
  let fetchCalls = 0;
  let geminiCalls = 0;
  const service = makeService({ ...baseEnvironment, OPENROUTER_API_KEY: '' }, {
    requestGemini: async () => { geminiCalls += 1; return geminiResponse(); },
  });
  await assert.rejects(service.request(requestArgs({ fetchImpl: async () => { fetchCalls += 1; throw new Error('must not call'); } })), (error) => error.category === 'not_configured');
  assert.equal(fetchCalls, 0);
  assert.equal(geminiCalls, 0);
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

test('rejects empty and malformed successful responses safely and retries a transient 5xx', async () => {
  let attempts = 0;
  const service = makeService(baseEnvironment);
  const result = await service.request(requestArgs({
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return new Response('upstream unavailable', { status: 502, headers: { 'content-type': 'text/plain' } });
      return okRouterResponse();
    },
  }));
  assert.equal(attempts, 2);
  assert.equal(result.provider, 'openrouter');

  const noTextService = makeService({ ...baseEnvironment, AI_FALLBACK_PROVIDER: '' }, {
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
