import assert from 'node:assert/strict';
import test from 'node:test';
import { generatePigPriceAnalysis } from '../services/openaiPigPriceService.js';

const structured = {
  analytics: {
    descriptive: 'The supplied references contain no verified local offer.',
    diagnostic: 'The available records do not support a local comparison.',
    prescriptive: 'Confirm the offer directly before selling.',
  },
  analysis: 'The supplied references contain no verified local offer.',
  suggestion: 'Confirm the offer directly before selling.',
  limitations: ['Synthetic test input only.'],
};

const providerPayload = (value = structured) => ({
  candidates: [{
    content: { parts: [{ text: JSON.stringify(value) }] },
    groundingMetadata: { groundingChunks: [{ web: { title: 'OpenRouter source', uri: 'https://www.da.gov.ph/source' } }] },
  }],
});

test('pig-price analysis disables tools and returns only independently verified source records', async () => {
  let captured;
  const result = await generatePigPriceAnalysis({
    locations: ['Calaca', 'Lemery', 'Balayan'],
    provincialReference: { location: 'Batangas', pricePhpPerKg: null },
    localPricePoints: [
      { location: 'Batangas province', pricePhpPerKg: 150, unit: 'PHP/kg liveweight', period: '2026-10', source: 'PSA', sourceUrl: 'https://openstat.psa.gov.ph/source', status: 'official_reference', verificationStatus: 'official_source', sourceKind: 'official_statistic', sourceType: 'official_statistic' },
      { location: 'Calaca', pricePhpPerKg: 152.5, unit: 'PHP/kg liveweight', period: '2026-10-30', source: 'user screenshot', sourceUrl: 'https://www.facebook.com/post', status: 'partially_verified', verificationStatus: 'user-provided-screenshot', sourceKind: 'user_provided_reference' },
    ],
    requestProvider: async (options) => {
      captured = options;
      return { payload: providerPayload(), provider: 'openrouter', model: 'resolved/provider-model', latencyMs: 49 };
    },
  });

  assert.equal(Object.hasOwn(captured, 'openRouterOptions'), false);
  assert.equal(result.success, true);
  assert.equal(result.provider, 'openrouter');
  assert.equal(result.model, 'resolved/provider-model');
  assert.equal(result.latencyMs, 49);
  assert.equal(captured.validateResponse(structured), true);
  assert.equal(captured.validateResponse({ ...structured, analytics: { descriptive: 'partial' } }), false);
  assert.equal(result.sources[0].url, 'https://openstat.psa.gov.ph/source');
  assert.equal(result.pricePoints.length, 1);
  assert.equal(result.pricePoints[0].location, 'Batangas province');
  assert.equal(captured.validateResponse({ ...structured, pricePoints: [{ fabricated: true }] }), false);
  assert.match(captured.body.contents[0].parts[0].text, /Do not use web search/);
  assert.doesNotMatch(captured.body.contents[0].parts[0].text, /user screenshot|facebook\.com/);
});

test('pig-price analysis never configures provider or OpenRouter web search', async () => {
  let captured;
  await generatePigPriceAnalysis({
    locations: ['Calaca', 'Lemery', 'Balayan'],
    provincialReference: { location: 'Batangas', pricePhpPerKg: null },
    requestProvider: async (options) => {
      captured = options;
      return { payload: providerPayload(), provider: 'openrouter', model: '@preset/prep-a-pig' };
    },
  });

  assert.equal(Object.hasOwn(captured, 'openRouterOptions'), false);
  assert.equal(Object.hasOwn(captured.body, 'tools'), false);
  assert.equal(captured.body.generationConfig.responseMimeType, 'application/json');
  assert.equal(captured.body.generationConfig.responseJsonSchema.type, 'object');
  assert.match(captured.body.contents[0].parts[0].text, /Do not use web search/);
  assert.match(captured.body.contents[0].parts[0].text, /Calaca/);
});

test('pig-price analysis rejects AI price points with non-public or incomplete sources', async () => {
  const invalidPoint = {
    location: 'Calaca',
    pricePhpPerKg: 150,
    unit: 'PHP/kg liveweight',
    period: '2026-11-29',
    source: 'unverified source',
    sourceUrl: 'javascript:alert(1)',
    status: 'found',
  };
  await assert.rejects(generatePigPriceAnalysis({
    locations: ['Calaca'],
    provincialReference: null,
    requestProvider: async () => ({ payload: providerPayload({ ...structured, pricePoints: [invalidPoint] }), provider: 'openrouter', model: '@preset/prep-a-pig' }),
  }), (error) => error.category === 'schema_validation');
});

test('pig-price analysis rejects reserved URLs, non-liveweight units, and impossible periods', async () => {
  const basePoint = {
    location: 'Calaca',
    pricePhpPerKg: 150,
    unit: 'PHP/kg liveweight',
    period: '2026-11-29',
    source: 'Department of Agriculture',
    sourceUrl: 'https://www.da.gov.ph/market-prices',
    status: 'found',
  };
  const invalidPoints = [
    { ...basePoint, sourceUrl: 'https://example.com/source' },
    { ...basePoint, sourceUrl: 'https://[::ffff:127.0.0.1]/source' },
    { ...basePoint, sourceUrl: 'https://192.0.2.1/source' },
    { ...basePoint, sourceUrl: 'https://198.51.100.1/source' },
    { ...basePoint, sourceUrl: 'https://203.0.113.1/source' },
    { ...basePoint, unit: 'PHP/kg dressed retail' },
    { ...basePoint, period: '2026-99-99' },
  ];
  for (const point of invalidPoints) {
    await assert.rejects(generatePigPriceAnalysis({
      locations: ['Calaca'],
      provincialReference: null,
      requestProvider: async () => ({ payload: providerPayload({ ...structured, pricePoints: [point] }), provider: 'openrouter', model: '@preset/prep-a-pig' }),
    }), (error) => error.category === 'schema_validation');
  }
});

test('pig-price analysis rejects incomplete structured responses', async () => {
  await assert.rejects(generatePigPriceAnalysis({
    locations: ['Calaca'],
    provincialReference: null,
    requestProvider: async () => ({ payload: providerPayload({ analysis: 'incomplete' }), provider: 'openrouter', model: '@preset/prep-a-pig' }),
  }), (error) => error.category === 'schema_validation');
});