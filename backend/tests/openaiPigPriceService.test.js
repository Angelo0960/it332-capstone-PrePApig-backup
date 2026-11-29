import assert from 'node:assert/strict';
import test from 'node:test';
import { generatePigPriceAnalysis } from '../services/openaiPigPriceService.js';

const structured = {
  pricePoints: [],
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

test('pig-price analysis omits provider web search when verified external search results are supplied', async () => {
  let captured;
  const result = await generatePigPriceAnalysis({
    locations: ['Calaca', 'Lemery', 'Balayan'],
    provincialReference: { location: 'Batangas', pricePhpPerKg: null },
    localPricePoints: [{ location: 'Calaca', pricePhpPerKg: 150, sourceUrl: 'https://example.com/price' }],
    webSearchAvailable: true,
    requestProvider: async (options) => {
      captured = options;
      return { payload: providerPayload(), provider: 'openrouter', model: 'resolved/provider-model', latencyMs: 49 };
    },
  });

  assert.equal(Object.hasOwn(captured.openRouterOptions || {}, 'tools'), false);
  assert.equal(result.success, true);
  assert.equal(result.provider, 'openrouter');
  assert.equal(result.model, 'resolved/provider-model');
  assert.equal(result.latencyMs, 49);
  assert.equal(captured.validateResponse(structured), true);
  assert.equal(captured.validateResponse({ ...structured, analytics: { descriptive: 'partial' } }), false);
  assert.equal(result.sources[0].url, 'https://www.da.gov.ph/source');
  assert.match(captured.body.contents[0].parts[0].text, /https:\/\/example\.com\/price/);
  assert.match(captured.body.contents[0].parts[0].text, /Do not perform additional web searches/);
});

test('pig-price analysis requests OpenRouter web search when external search is unavailable', async () => {
  let captured;
  await generatePigPriceAnalysis({
    locations: ['Calaca', 'Lemery', 'Balayan'],
    provincialReference: { location: 'Batangas', pricePhpPerKg: null },
    requestProvider: async (options) => {
      captured = options;
      return { payload: providerPayload(), provider: 'openrouter', model: '@preset/prep-a-pig' };
    },
  });

  assert.deepEqual(captured.openRouterOptions.tools, [{ type: 'openrouter:web_search' }]);
  assert.deepEqual(captured.body.tools, [{ google_search: {} }]);
  assert.equal(captured.body.generationConfig.responseMimeType, 'application/json');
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
  }), (error) => error.category === 'provider_error');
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
    }), (error) => error.category === 'provider_error');
  }
});

test('pig-price analysis rejects incomplete structured responses', async () => {
  await assert.rejects(generatePigPriceAnalysis({
    locations: ['Calaca'],
    provincialReference: null,
    requestProvider: async () => ({ payload: providerPayload({ analysis: 'incomplete' }), provider: 'openrouter', model: '@preset/prep-a-pig' }),
  }), (error) => error.category === 'provider_error');
});