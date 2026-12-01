import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const analyticsSource = readFileSync(new URL('../src/pages/AnalyticsReportScreen.jsx', import.meta.url), 'utf8');

test('hides the standalone Expense records panel while retaining records for expense analysis', () => {
  assert.equal(
    /Expense records\s*\(\{expenseRecords\.length\}\)/.test(analyticsSource),
    false,
    'Analytics should not render the standalone Expense records panel',
  );
  assert.equal(
    /expenseRecords\.slice\(0,\s*10\)/.test(analyticsSource),
    false,
    'Analytics should not render a recent expense-record list',
  );
  assert.match(analyticsSource, />\s*Expenses\s*<\/div>/, 'The expense summary chart should remain visible');
  assert.match(analyticsSource, /const sourceRecords = Array\.isArray\(financial\?\.expenseRecords\)/);
});
