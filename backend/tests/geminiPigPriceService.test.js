import assert from 'node:assert/strict';
import test from 'node:test';
import { generatePigPriceAnalysis } from '../services/geminiPigPriceService.js';

const structured = {
  pricePoints: [{ location: 'Lemery', pricePhpPerKg: 180, unit: 'PHP/kg liveweight', period: '2026-11-29', source: 'local source', sourceUrl: 'https://www.da.gov.ph/market-prices', status: 'found' }],
  analytics: { descriptive: 'Local observations are available.', diagnostic: 'Coverage is limited.', prescriptive: 'Confirm the latest offer.' },
  analysis: 'Local observations are available.',
  suggestion: 'Confirm the latest offer.',
  limitations: ['Local quotes may change.'],
};

test('legacy Gemini price import path routes through centralized provider service', async () => {
  let request;
  const result = await generatePigPriceAnalysis({
    locations: ['Calaca', 'Lemery', 'Balayan', 'Tuy'],
    provincialReference: { pricePhpPerKg: 172.73, period: '2026-06' },
    requestProvider: async (options) => {
      request = options;
      return {
        payload: {
          modelVersion: 'gemini-3.8-flash',
          candidates: [{
            content: { parts: [{ text: JSON.stringify(structured) }] },
            groundingMetadata: { groundingChunks: [{ web: { title: 'Local source', uri: 'https://www.da.gov.ph/source' } }] },
          }],
        },
        provider: 'gemini',
        model: 'gemini-3.8-flash',
      };
    },
  });

  assert.equal(result.success, true);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.model, 'gemini-3.8-flash');
  assert.equal(result.sources.length, 1);
  assert.equal(result.suggestion, structured.suggestion);
  assert.deepEqual(request.body.tools, [{ google_search: {} }]);
  assert.equal(request.body.generationConfig.responseMimeType, 'application/json');
  assert.match(request.body.contents[0].parts[0].text, /Calaca/);
});

test('central provider reports missing configuration without exposing a key', async () => {
  await assert.rejects(
    generatePigPriceAnalysis({ locations: ['Calaca', 'Lemery', 'Balayan'], apiKey: '' }),
    (error) => error.category === 'not_configured' && !error.message.includes('key value'),
  );
});