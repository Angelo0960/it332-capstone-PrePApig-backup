import assert from 'node:assert/strict';
import test from 'node:test';
import { generatePigPriceAnalysis } from '../services/geminiPigPriceService.js';

const structured = {
  analytics: { descriptive: 'The supplied provincial record is available.', diagnostic: 'Coverage is province-level and not a municipal buyer offer.', prescriptive: 'Confirm the latest buyer offer directly.' },
  analysis: 'The supplied evidence is a province-level reference.',
  suggestion: 'Confirm the current offer before selling.',
  limitations: ['This does not establish a municipality-level price.'],
};
const verifiedPricePoint = {
  location: 'Batangas province',
  pricePhpPerKg: 172.73,
  unit: 'PHP/kg liveweight',
  period: '2026-06',
  source: 'Philippine Statistics Authority',
  sourceUrl: 'https://openstat.psa.gov.ph/pxweb/api/v1/prices',
  sourceType: 'official_statistic',
  sourceKind: 'official_statistic',
  status: 'official_reference',
  verificationStatus: 'official_source',
};

test('legacy Gemini price import path uses the centralized provider without search or generated prices', async () => {
  let request;
  const result = await generatePigPriceAnalysis({
    locations: ['Calaca', 'Lemery', 'Balayan', 'Tuy'],
    provincialReference: { pricePhpPerKg: 172.73, period: '2026-06' },
    localPricePoints: [verifiedPricePoint, { location: 'Calaca', pricePhpPerKg: 180, status: 'found' }],
    requestProvider: async (options) => {
      request = options;
      return {
        payload: {
          modelVersion: '@preset/prep-a-pig',
          candidates: [{ content: { parts: [{ text: JSON.stringify(structured) }] } }],
        },
        provider: 'openrouter',
        model: '@preset/prep-a-pig',
      };
    },
  });

  assert.equal(result.success, true);
  assert.equal(result.provider, 'openrouter');
  assert.equal(result.model, '@preset/prep-a-pig');
  assert.equal(result.pricePoints.length, 1);
  assert.equal(result.pricePoints[0].pricePhpPerKg, verifiedPricePoint.pricePhpPerKg);
  assert.equal(result.pricePoints[0].verificationStatus, 'official_source');
  assert.equal(Object.hasOwn(result.pricePoints[0], 'sourceType'), false);
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].url, verifiedPricePoint.sourceUrl);
  assert.equal(result.suggestion, structured.suggestion);
  assert.equal(request.body.tools, undefined);
  assert.equal(request.body.contents[0].parts[0].text.includes('Calaca'), true);
  assert.equal(request.body.contents[0].parts[0].text.includes('172.73'), true);
});

test('central provider reports unavailable when neither configured provider can run', async () => {
  await assert.rejects(
    generatePigPriceAnalysis({ locations: ['Calaca', 'Lemery', 'Balayan'], apiKey: '' }),
    (error) => error.category === 'fallback_unavailable' && /both configured providers/i.test(error.message),
  );
});