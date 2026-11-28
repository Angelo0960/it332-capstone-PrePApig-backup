import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateFinancialSummary,
  buildFinancialSnapshotRecord,
  saveFinancialSnapshot,
} from '../services/financialSummaryService.js';
import { createFinancialReportHandler } from '../controllers/financialController.js';

const baseInput = {
  from: '2026-11-01',
  to: '2026-11-30',
  batchId: null,
  sales: [{ revenue: '200.00' }],
  salesAvailable: true,
  expenses: [{ amount: '30.00' }],
  feedRecords: [{ quantity_kg: '4', unit_price_at_usage: '5' }],
  vaccinationRecords: [{ dosage: '2', price_per_dose_at_usage: '7' }],
  batches: [{ id: 'batch-1', pig_count: 2, status: 'Active', sale_price_per_kg: null }],
  pigs: [{ batch_id: 'batch-1', weight: '20' }, { batch_id: 'batch-1', weight: '30' }],
  selectedPricePerKg: 12,
  referencePricePerKg: 10,
  priceSource: 'Calaca',
};

test('calculates the Reports financial summary from backend source records', () => {
  const result = calculateFinancialSummary(baseInput);
  assert.deepEqual(result, {
    actualRevenue: 200,
    recordedExpenses: 30,
    recordedProfit: 170,
    feedUsageCost: 20,
    vaccineUsageCost: 14,
    totalRecordedCosts: 64,
    standingWeightKg: 50,
    standingValue: 600,
    standingValueLessCosts: 536,
    pricePerKg: 12,
    priceBasis: 'selected market price: Calaca',
    missingFeedCostCount: 0,
    missingVaccineCostCount: 0,
    standingValueAvailable: true,
    totalRecordedCostsAvailable: true,
  });
});

test('marks costs unavailable when transaction-time cost inputs are missing', () => {
  const result = calculateFinancialSummary({
    ...baseInput,
    feedRecords: [{ quantity_kg: '4', unit_price_at_usage: null }],
    vaccinationRecords: [{ dosage: 'unknown', price_per_dose_at_usage: '7' }],
  });
  assert.equal(result.feedUsageCost, null);
  assert.equal(result.vaccineUsageCost, null);
  assert.equal(result.totalRecordedCosts, null);
  assert.equal(result.standingValueLessCosts, null);
  assert.equal(result.missingFeedCostCount, 1);
  assert.equal(result.missingVaccineCostCount, 1);
});

test('does not estimate standing value from an incomplete pig-weight set', () => {
  const result = calculateFinancialSummary({
    ...baseInput,
    pigs: [{ batch_id: 'batch-1', weight: '20' }],
  });
  assert.equal(result.standingWeightKg, null);
  assert.equal(result.standingValue, null);
  assert.equal(result.standingValueAvailable, false);
  assert.equal(result.standingValueLessCosts, null);
});

test('builds a stable database key for the filter and price assumptions', () => {
  const row = buildFinancialSnapshotRecord({
    ownerId: 'owner-1',
    from: baseInput.from,
    to: baseInput.to,
    batchId: 'batch-1',
    selectedPricePerKg: 12,
    referencePricePerKg: 10,
    priceSource: 'Calaca',
    summary: calculateFinancialSummary(baseInput),
  });
  assert.equal(row.owner_id, 'owner-1');
  assert.equal(row.scope_key, JSON.stringify(['2026-11-01', '2026-11-30', 'batch-1', '12.00', '10.00', 'Calaca']));
  assert.equal(row.standing_value, 600);
  assert.equal(row.total_recorded_costs, 64);
});

test('returns the exact persisted snapshot row from the upsert', async () => {
  const expected = { id: 'snapshot-1', scope_key: 'scope', updated_at: '2026-11-29T00:00:00Z' };
  const calls = [];
  const storage = {
    from(table) {
      calls.push(['from', table]);
      return {
        upsert(record, options) {
          calls.push(['upsert', record, options]);
          return {
            select(columns) {
              calls.push(['select', columns]);
              return { single: async () => ({ data: expected, error: null }) };
            },
          };
        },
      };
    },
  };
  const record = { owner_id: 'owner-1', scope_key: 'scope' };
  const saved = await saveFinancialSnapshot(storage, record);
  assert.deepEqual(saved, expected);
  assert.deepEqual(calls[0], ['from', 'financial_report_snapshots']);
  assert.deepEqual(calls[1], ['upsert', record, { onConflict: 'owner_id,scope_key' }]);
});

test('fails when a computed summary cannot be persisted', async () => {
  const storage = {
    from: () => ({
      upsert: () => ({
        select: () => ({ single: async () => ({ data: null, error: new Error('table missing') }) }),
      }),
    }),
  };
  await assert.rejects(saveFinancialSnapshot(storage, { owner_id: 'owner-1', scope_key: 'scope' }), /table missing/);
});

test('financial report endpoint persists and returns the backend-computed summary', async () => {
  const rows = {
    harvest_sales: [{ sale_date: '2026-11-02', revenue: '200', batch_id: 'batch-1' }],
    expenses: [{ id: 'expense-1', expense_date: '2026-11-03', amount: '30', batch_id: 'batch-1', expense_type: 'Other' }],
    feed_records: [{ id: 'feed-1', feeding_date: '2026-11-04', batch_id: 'batch-1', quantity_kg: '4', unit_price_at_usage: '5' }],
    vaccination_records: [{ id: 'vax-1', vaccination_date: '2026-11-05', batch_id: 'batch-1', dosage: '2', price_per_dose_at_usage: '7' }],
    pig_batches: [{ id: 'batch-1', pig_count: 2, status: 'Active', sale_price_per_kg: null }],
    pigs: [{ batch_id: 'batch-1', weight: '20' }, { batch_id: 'batch-1', weight: '30' }],
  };
  const storage = {
    queries: [],
    snapshot: null,
    from(table) {
      const query = {
        select: () => query,
        eq: (field, value) => { storage.queries.push([table, field, value]); return query; },
        order: () => query,
        gte: () => query,
        lte: () => query,
        in: () => query,
        range: async () => ({ data: rows[table] || [], error: null }),
        upsert: (record, options) => {
          storage.snapshot = { ...record, id: 'snapshot-1' };
          assert.equal(options.onConflict, 'owner_id,scope_key');
          return query;
        },
        single: async () => ({ data: storage.snapshot, error: null }),
      };
      return query;
    },
  };
  const handler = createFinancialReportHandler(storage);
  let statusCode = 200;
  let responseBody;
  const response = {
    status(code) { statusCode = code; return this; },
    json(body) { responseBody = body; return this; },
  };
  await handler({
    user: { id: 'owner-1' },
    query: {
      from: '2026-11-01',
      to: '2026-11-30',
      selected_price_per_kg: '12',
      reference_price_per_kg: '10',
      price_source: 'Calaca',
    },
  }, response);

  assert.equal(statusCode, 200);
  assert.equal(responseBody.success, true);
  assert.equal(responseBody.data.financialSummary.totalRecordedCosts, 64);
  assert.equal(responseBody.data.financialSummary.standingValue, 600);
  assert.equal(responseBody.data.financialSummary.standingValueLessCosts, 536);
  assert.equal(responseBody.data.financialSummary.storedAt, storage.snapshot.updated_at);
  assert.equal(storage.snapshot.owner_id, 'owner-1');
  assert.ok(storage.queries.some(([, field, value]) => field === 'owner_id' && value === 'owner-1'));
});

test('does not persist a selected-batch summary for a batch not owned by the caller', async () => {
  let upsertAttempted = false;
  const storage = {
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        gte: () => query,
        lte: () => query,
        in: () => query,
        range: async () => ({ data: [], error: null }),
        upsert: () => { upsertAttempted = true; return query; },
        single: async () => ({ data: { updated_at: '2026-11-29T00:00:00Z' }, error: null }),
      };
      return query;
    },
  };
  const handler = createFinancialReportHandler(storage);
  let statusCode = 200;
  const response = {
    status(code) { statusCode = code; return this; },
    json() { return this; },
  };
  await handler({
    user: { id: 'owner-1' },
    query: { batch_id: '00000000-0000-4000-8000-000000000001' },
  }, response);
  assert.equal(statusCode, 404);
  assert.equal(upsertAttempted, false);
});

test('returns a generic client-safe error when financial source storage fails', async () => {
  const storage = {
    from: () => { throw new Error('private schema details must not reach the client'); },
  };
  const handler = createFinancialReportHandler(storage);
  let statusCode = 200;
  let responseBody;
  const response = {
    status(code) { statusCode = code; return this; },
    json(body) { responseBody = body; return this; },
  };
  await handler({ user: { id: 'owner-1' }, query: {} }, response);
  assert.equal(statusCode, 500);
  assert.equal(responseBody.message, 'Financial report could not be generated. Please try again.');
  assert.doesNotMatch(responseBody.message, /private schema details/);
});

test('returns a generic client-safe error for a missing non-snapshot source table', async () => {
  const sourceTableError = Object.assign(
    new Error('relation "public.pig_batches" does not exist'),
    { code: '42P01' },
  );
  const storage = { from: () => { throw sourceTableError; } };
  const handler = createFinancialReportHandler(storage);
  let statusCode = 200;
  let responseBody;
  const response = {
    status(code) { statusCode = code; return this; },
    json(body) { responseBody = body; return this; },
  };
  await handler({ user: { id: 'owner-1' }, query: {} }, response);
  assert.equal(statusCode, 500);
  assert.equal(responseBody.message, 'Financial report could not be generated. Please try again.');
});

test('returns snapshot migration guidance only when the snapshot table is missing', async () => {
  const rows = { pig_batches: [], harvest_sales: [], expenses: [], feed_records: [], vaccination_records: [] };
  const storage = {
    from(table) {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        gte: () => query,
        lte: () => query,
        range: async () => ({ data: rows[table] || [], error: null }),
        upsert: () => query,
        single: async () => ({
          data: null,
          error: Object.assign(
            new Error('relation "public.financial_report_snapshots" does not exist'),
            { code: '42P01' },
          ),
        }),
      };
      return query;
    },
  };
  const handler = createFinancialReportHandler(storage);
  let statusCode = 200;
  let responseBody;
  const response = {
    status(code) { statusCode = code; return this; },
    json(body) { responseBody = body; return this; },
  };
  await handler({ user: { id: 'owner-1' }, query: {} }, response);
  assert.equal(statusCode, 503);
  assert.match(responseBody.message, /20261129_financial_report_snapshots\.sql/);
});

test('rejects invalid financial-summary price inputs before querying storage', async () => {
  const storage = { from: () => { throw new Error('must not query'); } };
  const handler = createFinancialReportHandler(storage);
  let statusCode = 200;
  const response = {
    status(code) { statusCode = code; return this; },
    json() { return this; },
  };
  await handler({ user: { id: 'owner-1' }, query: { selected_price_per_kg: '-1' } }, response);
  assert.equal(statusCode, 400);
});
