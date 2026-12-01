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
    pig_batches: [{ id: 'batch-a', owner_id: 'owner-a', batch_code: 'A', pig_count: 1, status: 'Active' }],
    pigs: [{ id: 'pig-a', owner_id: 'owner-a', batch_id: 'batch-a' }],
    pig_weight_history: [{
      id: 'history-a', owner_id: 'owner-a', pig_id: 'pig-a', weigh_in_date: '2026-01-02',
      recorded_weight: '12.5', is_baseline: false, baseline_source: null, record_source: null,
      created_at: '2026-01-02T12:00:00Z',
    }],
  };
  return {
    queries,
    from(table) {
      const trace = { table, filters: [], orders: [], fields: '' };
      queries.push(trace);
      const query = {
        select(fields) { trace.fields = fields; return query; },
        eq(field, value) { trace.filters.push(['eq', field, value]); return query; },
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

test('returns owner-scoped batch growth history in the report API shape', async () => {
  const storage = makeStorage();
  const handler = createBatchGrowthHistoryHandler({ storage });
  const res = makeResponse();
  await handler({ user: { id: 'owner-a' } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.available, true);
  assert.deepEqual(res.body.data, [{
    date: '2026-01-02',
    batch_id: 'batch-a',
    batch_code: 'A',
    average_weight_kg: 12.5,
    recorded_pig_count: 1,
  }]);
  assert.deepEqual(storage.queries.map(({ table }) => table).sort(), ['pig_batches', 'pig_weight_history', 'pigs']);
  for (const query of storage.queries) {
    assert.ok(query.filters.some(([operator, field, value]) => operator === 'eq' && field === 'owner_id' && value === 'owner-a'));
  }
  assert.match(storage.queries.find(({ table }) => table === 'pig_weight_history').fields, /baseline_source,record_source/);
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
