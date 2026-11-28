import assert from 'node:assert/strict';
import test from 'node:test';

const loadCalculator = async () => import('../src/utils/financialSummary.js').catch(() => null);

test('calculates recorded costs from loaded report rows without waiting for financial endpoint data', async () => {
  const module = await loadCalculator();
  assert.equal(typeof module?.calculateTotalRecordedCosts, 'function', 'recorded-cost calculator should be available');

  assert.equal(module.calculateTotalRecordedCosts({
    expenses: [{ amount: 25.50 }, { amount: '12.25' }],
    feedCost: 3.10,
    vaccineCost: 1.15,
    recordsScope: 'Last 30 days',
    currentScope: 'Last 30 days',
  }), 42);
});

test('calculates from the last successful cost-record scope despite unrelated report refresh errors', async () => {
  const module = await loadCalculator();
  assert.equal(typeof module?.calculateTotalRecordedCosts, 'function', 'recorded-cost calculator should be available');

  assert.equal(module.calculateTotalRecordedCosts({
    expenses: [],
    feedCost: 77645.08,
    vaccineCost: 889.18,
    recordsScope: 'Last 30 days',
    currentScope: 'Last 30 days',
  }), 78534.26);
});

test('keeps recorded costs unavailable until cost records for the selected scope are loaded and valid', async () => {
  const module = await loadCalculator();
  assert.equal(typeof module?.calculateTotalRecordedCosts, 'function', 'recorded-cost calculator should be available');

  assert.equal(module.calculateTotalRecordedCosts({ expenses: [], feedCost: 0, vaccineCost: 0, recordsScope: null, currentScope: 'Last 30 days' }), null);
  assert.equal(module.calculateTotalRecordedCosts({ expenses: [], feedCost: 0, vaccineCost: null, recordsScope: 'Last 30 days', currentScope: 'Last 30 days' }), null);
  assert.equal(module.calculateTotalRecordedCosts({ expenses: [{ amount: 'bad' }], feedCost: 0, vaccineCost: 0, recordsScope: 'Last 30 days', currentScope: 'Last 30 days' }), null);
  assert.equal(module.calculateTotalRecordedCosts({ expenses: [], feedCost: 0, vaccineCost: 0, recordsScope: 'This month', currentScope: 'Last 30 days' }), null);
});
