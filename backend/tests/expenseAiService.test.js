import assert from 'node:assert/strict';
import test from 'node:test';
import { generateExpenseAnalysis } from '../services/expenseAiService.js';

const summary = {
  totalRecordedCostsPhp: 1250,
  breakdown: [{ category: 'feed', amountPhp: 1000, percent: 80 }, { category: 'medicine', amountPhp: 250, percent: 20 }],
};
const structured = {
  analysis: 'Feed is the largest recorded cost category.',
  suggestion: 'Review feed purchases and compare supplier quotes.',
  riskLevel: 'medium',
  actions: ['Compare supplier quotes.'],
  limitations: ['This summary excludes unrecorded expenses.'],
};

const providerResult = (value = structured) => ({
  payload: { candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }] },
  provider: 'openrouter',
  model: 'resolved/provider-model',
  latencyMs: 38,
});

test('expense analysis uses the central provider and retains the verified recorded summary', async () => {
  let request;
  const result = await generateExpenseAnalysis({
    summary,
    requestProvider: async (options) => { request = options; return providerResult(); },
  });

  assert.equal(request.feature, 'expense_analysis');
  assert.equal(request.validateResponse(structured), true);
  assert.equal(request.validateResponse({ analysis: 'partial' }), false);
  assert.equal(request.body.generationConfig.responseMimeType, 'application/json');
  assert.match(request.body.contents[0].parts[0].text, /Do not invent costs, revenue, prices, causes, or operational facts/);
  assert.match(request.body.contents[0].parts[0].text, /"totalRecordedCostsPhp":1250/);
  assert.equal(result.success, true);
  assert.equal(result.provider, 'openrouter');
  assert.equal(result.model, 'resolved/provider-model');
  assert.equal(result.latencyMs, 38);
  assert.equal(result.analysis, structured.analysis);
  assert.deepEqual(result.actions, structured.actions);
});

test('expense analysis rejects malformed structured output before returning it', async () => {
  await assert.rejects(generateExpenseAnalysis({
    summary,
    requestProvider: async () => providerResult({ analysis: 'incomplete' }),
  }), (error) => error.category === 'provider_error' && error.provider === 'openrouter');
});
