import assert from 'node:assert/strict';
import test from 'node:test';
import { generateProfitAnalysis, getProfitAnalysisGenerationConfig } from '../services/profitAiService.js';

const makeStructuredAnalysis = ({ analysis = 'The standing estimate is above recorded period costs.', suggestion = 'Review the largest recorded cost category.', riskLevel = 'medium', actions = ['Compare supplier prices.'], limitations = ['Full lifecycle costs are unavailable.'] } = {}) => ({
  financialPerformance: { interpretation: analysis, metricReferences: ['standingValueLessCosts'] },
  costEfficiency: { interpretation: analysis, metricReferences: ['feedUsageCost'] },
  profitability: { interpretation: analysis, metricReferences: ['standingValueMarginPct'] },
  marketPriceSensitivity: { interpretation: analysis, metricReferences: ['marketPriceSensitivity'] },
  riskLevel,
  riskReasons: [{ reason: 'The ledger does not establish complete lifecycle profitability.', metricReferences: ['totalRecordedCosts'] }],
  suggestion,
  actions: actions.map((action) => ({ action, metricReferences: ['feedUsageCost'] })),
  limitations,
});

test('Gemini profit output config constrains the required JSON fields and allows adequate reasoning headroom', () => {
  const config = getProfitAnalysisGenerationConfig('gemini-3.8-flash');

  assert.equal(config.responseMimeType, 'application/json');
  assert.equal(config.maxOutputTokens, 65_536);
  assert.equal(config.thinkingConfig.thinkingLevel, 'LOW');
  assert.equal(config.responseJsonSchema.type, 'object');
  assert.ok(config.responseJsonSchema.properties.financialPerformance);
  assert.equal(config.responseJsonSchema.properties.actions.type, 'array');
  assert.deepEqual(config.responseJsonSchema.required, ['financialPerformance', 'costEfficiency', 'profitability', 'marketPriceSensitivity', 'riskLevel', 'riskReasons', 'suggestion', 'actions', 'limitations']);
  assert.deepEqual(config.responseJsonSchema.properties.riskLevel.enum, ['low', 'medium', 'high', 'unknown']);
});

test('profit analysis sends schema-constrained Gemini JSON and parses the required fields', async () => {
  let request;
  const result = await generateProfitAnalysis({
    context: { totalRecordedCostsPhp: 1000 },
    apiKey: 'test-key',
    model: 'gemini-3.8-flash',
    requestGemini: async (options) => {
      request = options;
      return { payload: { modelVersion: 'gemini-3.8-flash', candidates: [{
        finishReason: 'STOP',
        content: { parts: [{ text: JSON.stringify(makeStructuredAnalysis({
          analysis: 'Costs exceed estimated value.',
          suggestion: 'Review feed expenses.',
          riskLevel: 'medium',
          actions: ['Compare feed costs.'],
          limitations: ['No sale is recorded.'],
        })) }] },
      }] } };
    },
  });

  assert.equal(result.success, true);
  assert.equal(result.model, 'gemini-3.8-flash');
  assert.equal(result.financialPerformance.interpretation, 'Costs exceed estimated value.');
  assert.deepEqual(request.body.generationConfig, getProfitAnalysisGenerationConfig('gemini-3.8-flash'));
  assert.equal(request.maxRetries, 1);
  assert.equal(request.timeoutMs, 30_000);
});

test('Gemma 4 profit fallback sends a supported thinking level and output-token cap', async () => {
  let request;
  await generateProfitAnalysis({
    context: { financialIndicators: {} },
    apiKey: 'synthetic-gemini-key',
    model: 'gemma-4-31b-it',
    requestGemini: async (options) => {
      request = options;
      return { payload: { modelVersion: 'gemma-4-31b-it', candidates: [{
        finishReason: 'STOP',
        content: { parts: [{ text: JSON.stringify(makeStructuredAnalysis()) }] },
      }] } };
    },
  });

  assert.equal(request.body.generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL');
  assert.equal(request.body.generationConfig.maxOutputTokens, 32_768);
});

test('profit analysis uses the centralized OpenRouter provider and preserves deterministic context', async () => {
  let request;
  const result = await generateProfitAnalysis({
    context: { recordedCostsPhp: 1000, estimatedStandingValuePhp: 1450, estimatedMarginPhp: 450 },
    requestProvider: async (options) => {
      request = options;
      return {
        payload: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(makeStructuredAnalysis({
          analysis: 'The provided estimate is positive, but it is not a realized profit.',
          suggestion: 'Verify costs and buyer offers.',
          riskLevel: 'medium',
          actions: ['Verify recorded costs.'],
          limitations: ['No sale is recorded.'],
        })) }] } }] },
        provider: 'openrouter',
        model: 'resolved/provider-model',
        latencyMs: 57,
      };
    },
  });

  assert.equal(request.feature, 'profit_analysis');
  assert.equal(request.validateResponse(makeStructuredAnalysis()), true);
  assert.equal(request.validateResponse({ analysis: 'partial' }), false);
  assert.equal(request.validateResponse({ ...makeStructuredAnalysis(), fabricatedField: 'extra' }), false);
  assert.deepEqual(request.body.generationConfig.responseJsonSchema, getProfitAnalysisGenerationConfig().responseJsonSchema);
  assert.match(request.body.contents[0].parts[0].text, /Never calculate, revise, round differently, or invent them/);
  assert.match(request.body.contents[0].parts[0].text, /recordedProfit is a ledger balance, not realized profit/);
  assert.match(request.body.contents[0].parts[0].text, /"estimatedMarginPhp":450/);
  assert.equal(result.provider, 'openrouter');
  assert.equal(result.model, 'resolved/provider-model');
  assert.equal(result.latencyMs, 57);
});

test('profit prompt sends only the compact verified context when financial indicators are available', async () => {
  const context = {
    period: { from: '2026-01-01', to: '2026-01-31' },
    selection: 'selected batch',
    batchFilter: { batchId: 'batch-1', scope: 'selected batch only' },
    financialIndicators: {
      standingValueLessCosts: 450,
      feedUsageCost: 500,
      standingValueMarginPct: 31,
      marketPriceSensitivity: { scenarios: [] },
      totalRecordedCosts: 1000,
    },
    financialSummary: { rawRows: ['not needed by the model'] },
    priceBasis: { source: 'official benchmark' },
    growth: [{ pigIdentifier: 'PIG-001-001' }],
    weightMeasurementProvenance: [{ source: 'raw history' }],
    recordCounts: { sales: 2 },
    missingFinancialInformation: ['duplicate limitation'],
    limitations: ['Lifecycle costs are incomplete.'],
    priceSource: 'Batangas benchmark',
  };
  let prompt;
  await generateProfitAnalysis({
    context,
    requestProvider: async (options) => {
      prompt = options.body.contents[0].parts[0].text;
      return {
        payload: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(makeStructuredAnalysis()) }] } }] },
        provider: 'openrouter',
      };
    },
  });
  const verifiedContext = JSON.parse(prompt.split('Verified context: ').at(-1));
  assert.deepEqual(verifiedContext, {
    period: context.period,
    selection: context.selection,
    batchFilter: context.batchFilter,
    financialIndicators: context.financialIndicators,
    priceBasis: context.priceBasis,
    limitations: context.limitations,
    priceSource: context.priceSource,
  });
});

test('profit response requires relevant references for every available analysis area', async () => {
  const context = { financialIndicators: {
    actualRevenue: 12_000,
    recordedExpenses: 900,
    recordedProfit: 11_100,
    standingValue: 4_000,
    standingValueLessCosts: 3_100,
    feedUsageCost: 700,
    totalRecordedCosts: 900,
    standingValueMarginPct: 77.5,
    marketPriceSensitivity: { scenarios: [] },
  } };
  let validate;
  await generateProfitAnalysis({
    context,
    requestProvider: async (options) => {
      validate = options.validateResponse;
      return { payload: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(makeStructuredAnalysis()) }] } }] }, provider: 'openrouter' };
    },
  });
  const valid = makeStructuredAnalysis();
  assert.equal(validate(valid), true);
  assert.equal(validate({ ...valid, financialPerformance: { ...valid.financialPerformance, interpretation: 'Recorded sales reached PHP 12,000.' } }), true);
  assert.equal(validate({ ...valid, financialPerformance: { ...valid.financialPerformance, metricReferences: [] } }), false);
  assert.equal(validate({ ...valid, financialPerformance: { ...valid.financialPerformance, interpretation: 'Recorded revenue is PHP 999999.' } }), false);
});

test('profit response rejects verbose content and oversized lists', async () => {
  let validate;
  await generateProfitAnalysis({
    context: { financialIndicators: {
      standingValueLessCosts: 100,
      feedUsageCost: 50,
      totalRecordedCosts: 50,
      standingValueMarginPct: 50,
      marketPriceSensitivity: { scenarios: [] },
    } },
    requestProvider: async (options) => {
      validate = options.validateResponse;
      return { payload: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(makeStructuredAnalysis()) }] } }] }, provider: 'openrouter' };
    },
  });
  const valid = makeStructuredAnalysis();
  assert.equal(validate(valid), true);
  assert.equal(validate({ ...valid, financialPerformance: { ...valid.financialPerformance, interpretation: 'word '.repeat(90) } }), false);
  const overWordBudget = { ...valid, ...Object.fromEntries(['financialPerformance', 'costEfficiency', 'profitability', 'marketPriceSensitivity'].map((key) => [key, { ...valid[key], interpretation: 'word '.repeat(51) }])) };
  assert.equal(validate(overWordBudget), false);
  assert.equal(validate({ ...valid, riskReasons: [...valid.riskReasons, ...valid.riskReasons, ...valid.riskReasons] }), false);
  assert.equal(validate({ ...valid, actions: [...valid.actions, ...valid.actions, ...valid.actions, ...valid.actions] }), false);
  assert.equal(validate({ ...valid, limitations: [...valid.limitations, ...valid.limitations, ...valid.limitations] }), false);
});

test('profit analysis forwards client cancellation to the provider adapter', async () => {
  const signal = new AbortController().signal;
  let receivedSignal;
  await generateProfitAnalysis({
    context: { totalRecordedCostsPhp: 1000 },
    signal,
    requestProvider: async (options) => {
      receivedSignal = options.signal;
      return {
        payload: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(makeStructuredAnalysis({
          analysis: 'Costs exceed estimated value.',
          suggestion: 'Review recorded expenses.',
          riskLevel: 'medium',
          actions: ['Review records.'],
          limitations: ['This is an estimate.'],
        })) }] } }] },
        provider: 'openrouter',
        model: '@preset/prep-a-pig',
      };
    },
  });
  assert.equal(receivedSignal, signal);
});

test('legacy OpenAI endpoint settings do not bypass the selected Gemini provider', async () => {
  const previousEnvironment = {
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OPENAI_MODEL: process.env.OPENAI_MODEL,
  };
  process.env.OPENAI_BASE_URL = 'https://provider.example/v1';
  process.env.OPENAI_API_KEY = 'synthetic-openai-key';
  process.env.OPENAI_MODEL = 'synthetic-openai-model';
  let geminiCalls = 0;
  let openAiRequests = 0;

  try {
    const result = await generateProfitAnalysis({
      context: { totalRecordedCostsPhp: 1000 },
      apiKey: 'synthetic-gemini-key',
      model: 'gemini-3.8-flash',
      requestGemini: async () => {
        geminiCalls += 1;
        return { payload: { modelVersion: 'gemini-3.8-flash', candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: JSON.stringify(makeStructuredAnalysis({
            analysis: 'Costs exceed estimated value.',
            suggestion: 'Review feed expenses.',
            riskLevel: 'medium',
            actions: ['Compare feed costs.'],
            limitations: ['No sale is recorded.'],
          })) }] },
        }] } };
      },
      fetchImpl: async () => {
        openAiRequests += 1;
        return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(makeStructuredAnalysis({ analysis: 'OpenAI analysis.', suggestion: 'OpenAI suggestion.', riskLevel: 'low', actions: [], limitations: [] })) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });

    assert.equal(result.provider, 'gemini');
    assert.equal(result.model, 'gemini-3.8-flash');
    assert.equal(geminiCalls, 1);
    assert.equal(openAiRequests, 0);
  } finally {
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('missing Gemini credentials are classified before any provider request', async () => {
  let providerCalls = 0;
  await assert.rejects(generateProfitAnalysis({
    context: {},
    apiKey: '',
    model: 'gemini-3.8-flash',
    requestGemini: async () => {
      providerCalls += 1;
      throw new Error('Provider must not be called without a key');
    },
  }), (error) => {
    assert.equal(error.category, 'not_configured');
    assert.equal(error.provider, 'gemini');
    assert.equal(error.model, 'gemini-3.8-flash');
    assert.equal(error.providerCode, 'missing_api_key');
    return true;
  });
  assert.equal(providerCalls, 0);
});

test('profit analysis attaches Gemini model metadata to provider failures', async () => {
  const providerError = Object.assign(new Error('Gemini request failed.'), {
    category: 'network',
    providerStatus: null,
  });
  await assert.rejects(generateProfitAnalysis({
    context: {},
    apiKey: 'synthetic-gemini-key',
    model: 'gemini-3.8-flash',
    requestGemini: async () => { throw providerError; },
  }), (error) => {
    assert.equal(error, providerError);
    assert.equal(error.provider, 'gemini');
    assert.equal(error.model, 'gemini-3.8-flash');
    assert.equal(error.category, 'network');
    return true;
  });
});

test('incomplete model output is classified and includes its finish reason', async () => {
  await assert.rejects(generateProfitAnalysis({
    context: {},
    apiKey: 'test-key',
    model: 'gemini-3.8-flash',
    requestGemini: async () => ({ payload: { modelVersion: 'gemini-3.8-flash', candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] } }),
  }), (error) => error.category === 'provider_error' && error.providerCode === 'MAX_TOKENS');
});

test('valuation change metric is accepted and diagnostics identify unsupported numbers', async () => {
  const context = { financialIndicators: { standingValueLessCosts: 100, feedUsageCost: 50, standingValueMarginPct: 50, totalRecordedCosts: 50, valuationChangePerPhpPerKg: 20 } };
  await generateProfitAnalysis({ context, requestProvider: async ({body, validateResponse}) => {
    const valid = makeStructuredAnalysis();
    valid.marketPriceSensitivity.metricReferences = ['valuationChangePerPhpPerKg'];
    assert.equal(validateResponse(valid), true);
    assert.match(body.contents[0].parts[0].text, /Exact output schema:/);
    const invalid = {...valid, suggestion: 'Spend PHP 999999.'};
    assert.equal(validateResponse(invalid), false);
    assert.ok(validateResponse.diagnose(invalid).includes('unsupported_numbers'));
    return {provider:'gemini', payload:{candidates:[{content:{parts:[{text:JSON.stringify(valid)}]}}]}};
  }});
});
