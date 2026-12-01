import assert from 'node:assert/strict';
import test from 'node:test';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = `header.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.signature`;
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
const { createExpenseAiAnalysisHandler, loadOwnerExpenseRecords } = await import('../controllers/expenseAiController.js');
const { default: supabase } = await import('../config/supabase.js');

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

test('loads purchase outflows alongside expenses for All Batches using purchase_date', async (t) => {
  const queries = [];
  const rows = {
    expenses: [{ expense_type: 'Utilities', amount: '0', expense_date: '2026-11-22' }],
    inventory_purchases: [{ purchase_type: 'feed', total_amount: '10500.00', purchase_date: '2026-11-23' }],
  };
  t.mock.method(supabase, 'from', (table) => {
    const trace = { table, filters: [], selected: null };
    queries.push(trace);
    const query = {
      select(fields) { trace.selected = fields; return query; },
      eq(field, value) { trace.filters.push(['eq', field, value]); return query; },
      gte(field, value) { trace.filters.push(['gte', field, value]); return query; },
      lte(field, value) { trace.filters.push(['lte', field, value]); return query; },
      order() { return query; },
      range: async (start, end) => ({ data: (rows[table] || []).slice(start, end + 1), error: null }),
    };
    return query;
  });

  const records = await loadOwnerExpenseRecords({ ownerId: 'owner-a', from: '2026-11-01', to: '2026-11-30' });

  assert.equal(records.length, 2);
  const purchaseQuery = queries.find((query) => query.table === 'inventory_purchases');
  assert.ok(purchaseQuery);
  assert.match(purchaseQuery.selected, /purchase_type,total_amount,purchase_date/);
  assert.ok(purchaseQuery.filters.some(([op, key, value]) => op === 'eq' && key === 'owner_id' && value === 'owner-a'));
  assert.ok(purchaseQuery.filters.some(([op, key, value]) => op === 'gte' && key === 'purchase_date' && value === '2026-11-01'));
  assert.ok(purchaseQuery.filters.some(([op, key, value]) => op === 'lte' && key === 'purchase_date' && value === '2026-11-30'));
  assert.deepEqual(records[1], {
    expense_type: 'Feed purchase',
    amount: '10500.00',
    expense_date: '2026-11-23',
    source: 'inventory_purchases',
  });

  queries.length = 0;
  await loadOwnerExpenseRecords({
    ownerId: 'owner-a',
    from: '2026-11-01',
    to: '2026-11-30',
    batchId: '11111111-1111-4111-8111-111111111111',
  });
  assert.deepEqual(queries.map((query) => query.table), ['expenses']);
  assert.ok(queries[0].filters.some(([op, key]) => op === 'eq' && key === 'batch_id'));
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
