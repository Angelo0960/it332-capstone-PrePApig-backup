import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFinancialReportScope,
  getFinancialDataForScope,
} from '../src/utils/financialReportScope.js';

const makeScope = (overrides = {}) => buildFinancialReportScope({
  apiBase: 'https://api.example.test',
  ownerKey: 'farm-1',
  from: '2026-11-01',
  to: '2026-11-30',
  batchId: null,
  selectedPricePerKg: null,
  referencePricePerKg: null,
  priceSource: null,
  ...overrides,
});

test('identical report inputs resolve to one stable scope and URL', () => {
  const first = makeScope();
  const second = makeScope();

  assert.deepEqual(second, first);
  assert.equal(first.url, 'https://api.example.test/reports/financial?from=2026-11-01&to=2026-11-30');
});

test('financial scope changes only when a report input changes', () => {
  const base = makeScope();
  for (const input of [
    { to: '2026-12-01' },
    { batchId: 'batch-1' },
    { selectedPricePerKg: 102 },
    { referencePricePerKg: 99 },
    { selectedPricePerKg: 102, priceSource: 'Lemery' },
    { ownerKey: 'farm-2' },
  ]) {
    assert.notEqual(makeScope(input).key, base.key);
  }
});

test('a prior successful result is visible only for its matching scope', () => {
  const scopeA = makeScope();
  const scopeB = makeScope({ batchId: 'batch-1' });
  const result = { scopeKey: scopeA.key, data: { actualRevenue: 123 } };

  assert.equal(getFinancialDataForScope(result, scopeA.key), result.data);
  assert.equal(getFinancialDataForScope(result, scopeB.key), null);
});
