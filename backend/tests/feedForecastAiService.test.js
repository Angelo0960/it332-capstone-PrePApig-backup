import assert from 'node:assert/strict';
import test from 'node:test';

const jwtHeader = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
const jwtPayload = Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url');
const syntheticServiceKey = `${jwtHeader}.${jwtPayload}.test-signature`;
process.env.JWT_SECRET ||= 'feed-provider-order-test-secret-not-a-credential';
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= syntheticServiceKey;
process.env.SUPABASE_ANON_KEY ||= syntheticServiceKey;

const { generateFeedForecastAnalysis } = await import('../services/feedForecastAiService.js');

const forecast = { status: 'forecasted', calculatedMetrics: [], forecast: [], rationForecasts: [] };
const structured = {
  analysis: 'Recorded stock can be compared with the forecast.',
  suggestion: 'Review the feed plan before ordering.',
  riskLevel: 'low',
  actions: ['Review stock coverage.'],
  limitations: ['This is a planning estimate.'],
};

test('uses the centralized OpenRouter result for feed forecast interpretation without altering calculated inputs', async () => {
  const calls = [];
  let responseValidator;
  const result = await generateFeedForecastAnalysis({
    forecast,
    requestProviderImpl: async ({ prompt, validateResponse, generationConfig }) => {
      calls.push(prompt);
      responseValidator = validateResponse;
      assert.equal(generationConfig.responseJsonSchema.type, 'object');
      assert.deepEqual(generationConfig.responseJsonSchema.properties.riskLevel.enum, ['low', 'medium', 'high', 'unknown']);
      return { structured, provider: 'openrouter', model: '@preset/prep-a-pig', latencyMs: 123 };
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(responseValidator(structured), true);
  assert.equal(responseValidator({ ...structured, suggestion: 'Buy 10 bags.' }), false);
  assert.equal(responseValidator({ ...structured, fabricatedField: 'not part of the feed schema' }), false);
  assert.match(calls[0], /backend figures are authoritative/i);
  assert.match(calls[0], /Do not calculate, change, round, or restate any numerical figure/);
  assert.equal(result.provider, 'openrouter');
  assert.equal(result.model, '@preset/prep-a-pig');
  assert.equal(result.latencyMs, 123);
  assert.equal(result.analysis, structured.analysis);
  assert.equal(result.suggestion, structured.suggestion);
  assert.deepEqual(result.stockContext.rationForecasts, []);
});

test('rejects numeric narrative text instead of displaying it as an interpretation', async () => {
  await assert.rejects(generateFeedForecastAnalysis({
    forecast,
    requestProviderImpl: async () => ({
      structured: { ...structured, suggestion: 'Buy 10 bags.' },
      provider: 'openrouter',
      model: '@preset/prep-a-pig',
    }),
  }), (error) => error.category === 'provider_error');
});