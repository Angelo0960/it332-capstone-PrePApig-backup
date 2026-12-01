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
  inventoryPurchases: [],
  batches: [{ id: 'batch-1', pig_count: 2, status: 'Active', sale_price_per_kg: null }],
  pigs: [{ batch_id: 'batch-1', weight: '20' }, { batch_id: 'batch-1', weight: '30' }],
  selectedPricePerKg: 12,
  referencePricePerKg: 10,
  priceSource: 'Calaca',
};

test('calculates the Reports financial summary from backend source records', () => {
  const result = calculateFinancialSummary(baseInput);
  assert.equal(result.actualRevenue, 200);
  assert.equal(result.recordedExpenses, 30);
  assert.equal(result.inventoryPurchaseExpenditure, 0);
  assert.equal(result.operationalRecordedExpenses, 30);
  assert.equal(result.recordedProfit, 170);
  assert.equal(result.recordedCashFlow, 170);
  assert.equal(result.feedUsageCost, 20);
  assert.equal(result.vaccineUsageCost, 14);
  assert.equal(result.totalRecordedCosts, 64);
  assert.equal(result.totalOperatingCosts, 64);
  assert.equal(result.standingWeightKg, 50);
  assert.equal(result.activePigCount, 2);
  assert.equal(result.standingValue, 600);
  assert.equal(result.standingValueLessCosts, 536);
  assert.equal(result.pricePerKg, 12);
  assert.equal(result.priceBasis, 'selected market price: Calaca');
  assert.equal(result.missingExpenseAmountCount, 0);
  assert.equal(result.missingFeedCostCount, 0);
  assert.equal(result.missingVaccineCostCount, 0);
  assert.equal(result.standingValueAvailable, true);
  assert.equal(result.totalRecordedCostsAvailable, true);
  assert.equal(result.totalOperatingCostsAvailable, true);
});

test('excludes inventory purchase outflow from consumption-basis operating costs', () => {
  const result = calculateFinancialSummary({
    ...baseInput,
    expenses: [
      { expense_type: 'Feed', amount: '100.00' },
      { expense_type: 'Vaccine', amount: '25.00' },
      { expense_type: 'Utilities', amount: '10.00' },
    ],
    feedRecords: [{ quantity_kg: '5', unit_price_at_usage: '2.00' }],
    vaccinationRecords: [{ dosage: '3', price_per_dose_at_usage: '4.00' }],
  });

  assert.equal(result.recordedExpenses, 135);
  assert.equal(result.recordedProfit, 65);
  assert.equal(result.recordedCashFlow, 65);
  assert.equal(result.inventoryPurchaseExpenditure, 125);
  assert.equal(result.operationalRecordedExpenses, 10);
  assert.equal(result.totalRecordedCosts, 32);
  assert.equal(result.totalOperatingCosts, 32);
  assert.equal(result.standingValueLessCosts, 568);
});

test('includes purchase cash outflows in the ledger while preserving consumption costs and standing value', () => {
  const result = calculateFinancialSummary({
    ...baseInput,
    inventoryPurchases: [
      { id: 'feed-purchase', purchase_type: 'feed', item_name: 'Tmpbc5', quantity: 50, unit: 'kg', unit_price: 82.8, total_amount: 4140, purchase_date: '2026-11-10' },
      { id: 'vaccine-purchase', purchase_type: 'vaccine', item_name: 'Vaccine A', quantity: 50, unit: 'dose', unit_price: 20, total_amount: 1000, purchase_date: '2026-11-11' },
    ],
  });

  assert.equal(result.recordedExpenses, 5170);
  assert.equal(result.recordedProfit, -4970);
  assert.equal(result.inventoryPurchaseExpenditure, 5140);
  assert.equal(result.feedPurchaseExpenditure, 4140);
  assert.equal(result.vaccineRestockingExpenditure, 1000);
  assert.equal(result.inventoryPurchaseTransactionCount, 2);
  assert.equal(result.totalOperatingCosts, 64);
  assert.equal(result.standingValue, 600);
  assert.equal(result.standingValueLessCosts, 536);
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
  assert.ok(row.financial_indicators);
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
    harvest_sales: [{ sale_date: '2026-11-02', revenue: '2412479.81', batch_id: 'batch-1' }],
    expenses: [],
    feed_records: [{ id: 'feed-1', feeding_date: '2026-11-04', batch_id: 'batch-1', quantity_kg: '1', unit_price_at_usage: '97209.48' }],
    vaccination_records: [{ id: 'vax-1', vaccination_date: '2026-11-05', batch_id: 'batch-1', dosage: '1', price_per_dose_at_usage: '369.63' }],
    inventory_purchases: [{ id: 'purchase-1', purchase_type: 'feed', item_name: 'HPSPM', quantity: '250', unit: 'kg', unit_price: '42.00', total_amount: '10500.00', purchase_date: '2026-11-23', expiry_date: null, inventory_reference: 'feed-stock-1', notes: null }],
    pig_batches: [{ id: 'batch-1', pig_count: 10, status: 'Active', sale_price_per_kg: null }],
    pigs: Array.from({ length: 10 }, () => ({ batch_id: 'batch-1', weight: '298.963' })),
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
      selected_price_per_kg: '139.44',
      reference_price_per_kg: '10',
      price_source: 'Calaca',
    },
  }, response);

  assert.equal(statusCode, 200);
  assert.equal(responseBody.success, true);
  assert.equal(responseBody.data.actualRevenue, 2412479.81);
  assert.equal(responseBody.data.financialSummary.actualRevenue, 2412479.81);
  assert.equal(responseBody.data.recordedExpenses, 10500);
  assert.equal(responseBody.data.recordedProfit, 2401979.81);
  assert.equal(responseBody.data.financialSummary.totalRecordedCosts, 97579.11);
  assert.equal(responseBody.data.financialSummary.recordedExpenses, 10500);
  assert.equal(responseBody.data.financialSummary.inventoryPurchaseExpenditure, 10500);
  assert.equal(responseBody.data.financialSummary.feedPurchaseExpenditure, 10500);
  assert.equal(responseBody.data.financialSummary.vaccineRestockingExpenditure, 0);
  assert.equal(responseBody.data.financialSummary.inventoryPurchaseTransactionCount, 1);
  assert.equal(responseBody.data.financialSummary.inventoryPurchaseTransactions[0].itemName, 'HPSPM');
  assert.equal(responseBody.data.financialSummary.feedUsageCost, 97209.48);
  assert.equal(responseBody.data.financialSummary.vaccineUsageCost, 369.63);
  assert.equal(responseBody.data.financialSummary.operationalRecordedExpenses, 0);
  assert.equal(responseBody.data.financialSummary.standingValue, 416874.01);
  assert.equal(responseBody.data.financialSummary.standingValueLessCosts, 319294.9);
  assert.equal(responseBody.data.monthly[0].expenses, 10500);
  assert.equal(responseBody.data.expenseCount, 1);
  assert.deepEqual(responseBody.data.expenseRecords.map((row) => ({
    id: row.id,
    expense_type: row.expense_type,
    amount: row.amount,
    expense_date: row.expense_date,
    description: row.description,
    source: row.source,
  })), [
    { id: 'inventory-purchase:purchase-1', expense_type: 'Feed purchase', amount: 10500, expense_date: '2026-11-23', description: 'HPSPM', source: 'inventory_purchases' },
  ]);
  assert.deepEqual(responseBody.data.expenseBreakdown, [{ expense_type: 'Feed purchase', amount: 10500 }]);
  assert.equal(responseBody.data.financialSummary.standingValue, 416874.01);
  assert.equal(responseBody.data.financialSummary.standingValueLessCosts, 319294.9);
  assert.equal(responseBody.data.financialSummary.storedAt, storage.snapshot.updated_at);
  assert.equal(responseBody.data.snapshotStored, true);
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

test('serves calculated financial data when the optional snapshot table is missing', async () => {
  const rows = {
    pig_batches: [],
    harvest_sales: [{ id: 'sale-1', sale_date: '2026-11-03', revenue: '125.00', batch_id: null }],
    expenses: [],
    feed_records: [],
    vaccination_records: [],
  };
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
  assert.equal(statusCode, 200);
  assert.equal(responseBody.success, true);
  assert.equal(responseBody.data.actualRevenue, 125);
  assert.equal(responseBody.data.financialSummary.actualRevenue, 125);
  assert.equal(responseBody.data.financialSummary.recordedProfit, 125);
  assert.equal(responseBody.data.snapshotStored, false);
});

test('serves calculated financial data when snapshot cost-breakdown columns are missing', async () => {
  const rows = { harvest_sales: [], expenses: [], feed_records: [], vaccination_records: [], pig_batches: [] };
  const missingColumn = Object.assign(
    new Error("Could not find the 'total_operating_costs' column of 'financial_report_snapshots' in the schema cache"),
    { code: 'PGRST204' },
  );
  const storage = {
    from(table) {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        gte: () => query,
        lte: () => query,
        in: () => query,
        range: async () => ({ data: rows[table] || [], error: null }),
        upsert: () => ({ select: () => ({ single: async () => ({ data: null, error: missingColumn }) }) }),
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
  assert.equal(statusCode, 200);
  assert.equal(responseBody.success, true);
  assert.equal(responseBody.data.financialSummary.actualRevenue, 0);
  assert.equal(responseBody.data.snapshotStored, false);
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

test('calculates backend financial decision indicators from the same summary figures', () => {
  const result = calculateFinancialSummary({
    sales: [{ revenue: '2412479.81' }],
    expenses: [],
    feedRecords: [{ quantity_kg: '1', unit_price_at_usage: '74019.68' }],
    vaccinationRecords: [{ dosage: '1', price_per_dose_at_usage: '396.36' }],
    batches: [{ id: 'batch-1', pig_count: 2, status: 'Active', sale_price_per_kg: null }],
    pigs: [
      { batch_id: 'batch-1', weight: '655' },
      { batch_id: 'batch-1', weight: '655' },
    ],
    selectedPricePerKg: 152.5,
    costsAttributableToActivePigs: true,
  });

  assert.equal(result.actualRevenue, 2412479.81);
  assert.equal(result.totalRecordedCosts, 74416.04);
  assert.equal(result.standingValue, 199775);
  assert.equal(result.standingValueLessCosts, 125358.96);
  assert.equal(result.standingWeightKg, 1310);
  assert.ok(Math.abs(result.standingValueMarginPct - 62.75) < 0.01);
  assert.ok(Math.abs(result.costToStandingValuePct - 37.25) < 0.01);
  assert.ok(Math.abs(result.feedCostContributionPct - 99.47) < 0.01);
  assert.ok(Math.abs(result.vaccineCostContributionPct - 0.53) < 0.01);
  assert.ok(Math.abs(result.standingValueToCostRatio - 2.68) < 0.01);
  assert.ok(Math.abs(result.periodCostRecoveryPricePerKg - 56.81) < 0.01);
  assert.equal(result.valuationChangePerPhpPerKg, 1310);
  assert.equal(result.realizedProfit, null);
});
