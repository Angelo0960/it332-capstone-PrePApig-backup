import assert from 'node:assert/strict';
import test from 'node:test';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = `header.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.signature`;
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
const { createBatchGrowthHistoryHandler } = await import('../controllers/batchGrowthController.js');
const { default: reportRouter } = await import('../routes/reportRoutes.js');

const makeResponse = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(value) { this.body = value; return this; },
});

const makeStorage = ({ missingHistory = false } = {}) => {
  const queries = [];
  const tables = {
    pig_batches: [
      { id: 'batch-a', owner_id: 'owner-a', batch_code: 'A', pig_count: 1, status: 'Active' },
      { id: 'batch-b', owner_id: 'owner-a', batch_code: 'B', pig_count: 1, status: 'Sold' },
    ],
    pigs: [
      { id: 'pig-a', owner_id: 'owner-a', batch_id: 'batch-a' },
      { id: 'pig-b', owner_id: 'owner-a', batch_id: 'batch-b' },
    ],
    pig_weight_history: [
      {
        id: 'history-a', owner_id: 'owner-a', pig_id: 'pig-a', weigh_in_date: '2026-01-02', age_days: 10,
        recorded_weight: '12.5', is_baseline: false, baseline_source: null, record_source: null,
        created_at: '2026-01-02T12:00:00Z',
      },
      {
        id: 'history-b', owner_id: 'owner-a', pig_id: 'pig-b', weigh_in_date: '2026-01-02', age_days: 2,
        recorded_weight: '8.5', is_baseline: false, baseline_source: null, record_source: 'feed_calculated',
        created_at: '2026-01-02T12:00:00Z',
      },
    ],
  };
  return {
    queries,
    from(table) {
      const trace = { table, filters: [], orders: [], fields: '' };
      queries.push(trace);
      const query = {
        select(fields) { trace.fields = fields; return query; },
        eq(field, value) { trace.filters.push(['eq', field, value]); return query; },
        gte(field, value) { trace.filters.push(['gte', field, value]); return query; },
        lte(field, value) { trace.filters.push(['lte', field, value]); return query; },
        order(field, options) { trace.orders.push([field, options]); return query; },
        range: async (start, end) => missingHistory && table === 'pig_weight_history'
          ? { data: null, error: { code: 'PGRST205', message: 'history table missing' } }
          : { data: (tables[table] || []).slice(start, end + 1), error: null },
      };
      return query;
    },
  };
};

test('mounts the batch growth endpoint under the authenticated report router', () => {
  const route = reportRouter.stack.find((layer) => layer.route?.path === '/batch-growth-history');
  assert.ok(route);
  assert.equal(route.route.methods.get, true);
  assert.ok(reportRouter.stack.some((layer) => layer.name === 'authMiddleware' && !layer.route));
});

test('returns owner-scoped, date-filtered growth history including sold batches', async () => {
  const storage = makeStorage();
  const handler = createBatchGrowthHistoryHandler({ storage });
  const res = makeResponse();
  await handler({
    user: { id: 'owner-a' },
    query: { from: '2026-01-01', to: '2026-01-31' },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.available, true);
  assert.deepEqual(res.body.data, [
    {
      batch_id: 'batch-b', batch_code: 'B', age_days: 2, average_weight_kg: 8.5,
      recorded_pig_count: 1, weight_source: 'estimated',
    },
    {
      batch_id: 'batch-a', batch_code: 'A', age_days: 10, average_weight_kg: 12.5,
      recorded_pig_count: 1, weight_source: 'measured',
    },
  ]);
  assert.deepEqual(storage.queries.map(({ table }) => table).sort(), ['pig_batches', 'pig_weight_history', 'pigs']);
  for (const query of storage.queries) {
    assert.ok(query.filters.some(([operator, field, value]) => operator === 'eq' && field === 'owner_id' && value === 'owner-a'));
  }
  const historyQuery = storage.queries.find(({ table }) => table === 'pig_weight_history');
  assert.match(historyQuery.fields, /age_days/);
  assert.match(historyQuery.fields, /baseline_source,record_source/);
  assert.ok(historyQuery.filters.some(([operator, field, value]) => operator === 'gte' && field === 'weigh_in_date' && value === '2026-01-01'));
  assert.ok(historyQuery.filters.some(([operator, field, value]) => operator === 'lte' && field === 'weigh_in_date' && value === '2026-01-31'));
  assert.deepEqual(res.body.batches.map(({ status }) => status), ['Active', 'Sold']);
});

test('rejects malformed growth date bounds before querying storage', async () => {
  const storage = makeStorage();
  const handler = createBatchGrowthHistoryHandler({ storage });
  const res = makeResponse();
  await handler({ user: { id: 'owner-a' }, query: { from: 'not-a-date' } }, res);

  assert.equal(res.statusCode, 400);
  assert.equal(storage.queries.length, 0);
});

test('returns a migration-aware unavailable state when weight history is not installed', async () => {
  const storage = makeStorage({ missingHistory: true });
  const handler = createBatchGrowthHistoryHandler({ storage });
  const res = makeResponse();
  await handler({ user: { id: 'owner-a' } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.available, false);
  assert.deepEqual(res.body.data, []);
  assert.match(res.body.message, /weight-history migrations/i);
});

test('requires an authenticated owner before loading batch records', async () => {
  const storage = makeStorage();
  const handler = createBatchGrowthHistoryHandler({ storage });
  const res = makeResponse();
  await handler({}, res);

  assert.equal(res.statusCode, 401);
  assert.equal(storage.queries.length, 0);
});
