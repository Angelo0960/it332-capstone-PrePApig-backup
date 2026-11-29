import assert from 'node:assert/strict';
import test from 'node:test';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = `header.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.signature`;
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
const { createExpenseAiAnalysisHandler } = await import('../controllers/expenseAiController.js');

const makeResponse = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(value) { this.body = value; return this; },
});

const request = (body = {}) => ({
  user: { id: 'owner-a' },
  requestId: 'request-123',
  body,
});

test('expense AI route builds context from owner-scoped records and ignores client-supplied summaries', async () => {
  let loaded;
  let generated;
  const handler = createExpenseAiAnalysisHandler({
    loadExpenses: async (args) => { loaded = args; return [
      { expense_type: 'Feed', amount: 500, expense_date: '2026-11-08', description: 'exclude me' },
      { expense_type: 'Medicine', amount: 250, expense_date: '2026-11-09' },
    ]; },
    generateAnalysis: async (args) => { generated = args; return { success: true, analysis: 'Recorded costs are led by feed.' }; },
  });
  const res = makeResponse();
  await handler(request({ from: '2026-11-01', to: '2026-11-30', batch_id: '11111111-1111-4111-8111-111111111111', summary: { totalRecordedCostsPhp: 999999 } }), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.available, true);
  assert.deepEqual(loaded, { ownerId: 'owner-a', from: '2026-11-01', to: '2026-11-30', batchId: '11111111-1111-4111-8111-111111111111' });
  assert.equal(generated.ownerId, 'owner-a');
  assert.equal(generated.summary.totalRecordedCostsPhp, 750);
  assert.equal(generated.summary.recordCount, 2);
  assert.equal(JSON.stringify(generated.summary).includes('exclude me'), false);
  assert.equal(generated.summary.totalRecordedCostsPhp === 999999, false);
});

test('expense AI route returns a clear no-data state without contacting the provider', async () => {
  let providerCalls = 0;
  const handler = createExpenseAiAnalysisHandler({
    loadExpenses: async () => [],
    generateAnalysis: async () => { providerCalls += 1; return {}; },
  });
  const res = makeResponse();
  await handler(request({ from: '2026-11-01', to: '2026-11-29' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.available, false);
  assert.match(res.body.message, /No recorded expenses/);
  assert.equal(providerCalls, 0);
});

test('expense AI route rejects an invalid date range or batch before reading data', async () => {
  let loads = 0;
  const handler = createExpenseAiAnalysisHandler({
    loadExpenses: async () => { loads += 1; return []; },
  });
  const res = makeResponse();
  await handler(request({ from: '2026-02-30', to: '2026-03-01', batch_id: 'not-a-uuid' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(loads, 0);
});

test('expense AI route rejects missing or overlong date ranges before reading data', async () => {
  let loads = 0;
  const handler = createExpenseAiAnalysisHandler({
    loadExpenses: async () => { loads += 1; return []; },
  });
  const missing = makeResponse();
  const overlong = makeResponse();

  await handler(request(), missing);
  await handler(request({ from: '2025-11-28', to: '2026-11-29' }), overlong);

  assert.equal(missing.statusCode, 400);
  assert.equal(overlong.statusCode, 400);
  assert.equal(loads, 0);
});

test('expense AI route caps records and does not invoke the provider when the cap is exceeded', async () => {
  let providerCalls = 0;
  const rows = Array.from({ length: 5001 }, (_, index) => ({
    expense_type: `category-${index}`,
    amount: 1,
    expense_date: '2026-11-15',
  }));
  const handler = createExpenseAiAnalysisHandler({
    loadExpenses: async () => rows,
    generateAnalysis: async () => { providerCalls += 1; return {}; },
  });
  const res = makeResponse();
  await handler(request({ from: '2026-11-01', to: '2026-11-29' }), res);

  assert.equal(res.statusCode, 413);
  assert.equal(res.body.success, false);
  assert.equal(res.body.errorCategory, 'input_limit');
  assert.equal(providerCalls, 0);
});

test('expense AI route requires an authenticated owner', async () => {
  const handler = createExpenseAiAnalysisHandler({ loadExpenses: async () => [] });
  const res = makeResponse();
  await handler({ body: {} }, res);
  assert.equal(res.statusCode, 401);
});
