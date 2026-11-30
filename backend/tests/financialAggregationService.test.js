import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateFinancialCosts, loadFinancialCostRecords } from '../services/financialAggregationService.js';

const makeStorage = (rowsByTable) => {
  const queries = [];
  return {
    queries,
    from(table) {
      const trace = { table, filters: [], selected: null, range: null };
      queries.push(trace);
      const query = {
        select(columns) { trace.selected = columns; return query; },
        eq(field, value) { trace.filters.push(['eq', field, value]); return query; },
        gte(field, value) { trace.filters.push(['gte', field, value]); return query; },
        lte(field, value) { trace.filters.push(['lte', field, value]); return query; },
        order() { return query; },
        range(start, end) {
          trace.range = [start, end];
          const rows = rowsByTable[table] || [];
          return Promise.resolve({ data: rows.slice(start, end + 1), error: null });
        },
      };
      return query;
    },
  };
};

test('loads every cost source with the same owner, inclusive date, and optional batch filters', async () => {
  const storage = makeStorage({
    expenses: [{ id: 'e1' }],
    feed_records: [{ id: 'f1' }],
    vaccination_records: [{ id: 'v1' }],
  });
  const records = await loadFinancialCostRecords({
    storage,
    ownerId: 'owner-1',
    from: '2026-11-01',
    to: '2026-11-30',
    batchId: 'batch-1',
    pageSize: 100,
  });

  assert.deepEqual(Object.keys(records), ['expenses', 'feedRecords', 'vaccinationRecords']);
  assert.equal(storage.queries.length, 3);
  const dateField = { expenses: 'expense_date', feed_records: 'feeding_date', vaccination_records: 'vaccination_date' };
  for (const query of storage.queries) {
    const field = dateField[query.table];
    assert.ok(query.filters.some(([op, key, value]) => op === 'eq' && key === 'owner_id' && value === 'owner-1'));
    assert.ok(query.filters.some(([op, key, value]) => op === 'gte' && key === field && value === '2026-11-01'));
    assert.ok(query.filters.some(([op, key, value]) => op === 'lte' && key === field && value === '2026-11-30'));
    assert.ok(query.filters.some(([op, key, value]) => op === 'eq' && key === 'batch_id' && value === 'batch-1'));
  }
});

test('separates inventory purchase outflow from consumed inventory costs to avoid double counting', () => {
  const result = aggregateFinancialCosts({
    expenses: [
      { expense_type: 'Feed', amount: '100.00' },
      { expense_type: 'Vaccine', amount: '25.00' },
      { expense_type: 'Utilities', amount: '10.00' },
    ],
    feedRecords: [{ quantity_kg: '5', unit_price_at_usage: '2.00' }],
    vaccinationRecords: [{ dosage: '3', price_per_dose_at_usage: '4.00' }],
  });

  assert.equal(result.recordedExpenses, 135);
  assert.equal(result.inventoryPurchaseExpenditure, 125);
  assert.equal(result.operationalRecordedExpenses, 10);
  assert.equal(result.feedUsageCost, 10);
  assert.equal(result.vaccineUsageCost, 12);
  assert.equal(result.totalOperatingCosts, 32);
  assert.equal(result.totalOperatingCostsAvailable, true);
});

test('separates pig acquisition outlays from operating-expense categories', () => {
  const result = aggregateFinancialCosts({
    expenses: [
      { expense_type: 'Piglet purchase', amount: '2500.00' },
      { expense_type: 'Utilities', amount: '25.00' },
    ],
  });

  assert.equal(result.pigAcquisitionCost, 2500);
  assert.equal(result.operationalRecordedExpenses, 2525);
  assert.deepEqual(result.operationalExpenseBreakdown, [
    { category: 'Pig acquisition', amountPhp: 2500 },
    { category: 'Utilities', amountPhp: 25 },
  ]);
});

test('preserves missing historical usage prices as unavailable rather than estimating from purchases', () => {
  const result = aggregateFinancialCosts({
    expenses: [{ expense_type: 'Feed', amount: '100.00' }],
    feedRecords: [{ quantity_kg: '5', unit_price_at_usage: null }],
    vaccinationRecords: [],
  });

  assert.equal(result.inventoryPurchaseExpenditure, 100);
  assert.equal(result.feedUsageCost, null);
  assert.equal(result.totalOperatingCosts, null);
  assert.equal(result.missingFeedCostCount, 1);
  assert.equal(result.totalOperatingCostsAvailable, false);
});
