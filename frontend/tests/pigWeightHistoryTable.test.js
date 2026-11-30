import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import PigWeightHistoryTable from '../src/components/PigWeightHistoryTable.js';

const render = (pig) => renderToStaticMarkup(createElement(PigWeightHistoryTable, { pig }));

test('renders the selected pig weigh-ins as an accessible chronological table', () => {
  const markup = render({
    id: 'pig-17',
    weight: 32.5,
    weight_history: [
      { id: 'latest', weigh_in_date: '2026-11-20', age_days: 139, recorded_weight: 32.5 },
      { id: 'baseline', weigh_in_date: '2026-11-01', age_days: 120, recorded_weight: 25, is_baseline: true, baseline_source: 'batch_start' },
    ],
  });

  assert.match(markup, /<table\b/);
  assert.match(markup, /Weight history for pig pig-17/);
  for (const heading of ['Weigh-in date', 'Age', 'Weight', 'Change', 'Record type']) {
    assert.match(markup, new RegExp(`<th[^>]*>${heading}</th>`));
  }
  assert.ok(markup.indexOf('2026-11-01') < markup.indexOf('2026-11-20'));
  assert.match(markup, /25\.00 kg/);
  assert.match(markup, /32\.50 kg/);
  assert.match(markup, /\+7\.50 kg/);
  assert.match(markup, /Batch start weight baseline/);
});

test('fills the available width without forcing horizontal scrolling', () => {
  const markup = render({
    id: 'pig-20',
    weight_history: [{ id: 'record-1', weigh_in_date: '2026-11-25', recorded_weight: 30, age_days: 140 }],
  });

  assert.match(markup, /class="[^"]*w-full[^"]*table-fixed/);
  assert.match(markup, /break-words/);
  assert.doesNotMatch(markup, /overflow-x-auto|min-w-\[/);
  assert.doesNotMatch(markup, /whitespace-nowrap/);
});

test('keeps the no-history state distinct from the current weight snapshot', () => {
  const markup = render({ id: 'pig-18', weight: 41.2 });

  assert.doesNotMatch(markup, /<table\b/);
  assert.match(markup, /No recorded weigh-ins yet/);
  assert.match(markup, /current weight is not shown as historical data/);
  assert.doesNotMatch(markup, /41\.20 kg/);
});

test('shows the migration notice when per-pig history storage is unavailable', () => {
  const markup = render({ id: 'pig-19', weight_history_available: false });

  assert.doesNotMatch(markup, /<table\b/);
  assert.match(markup, /Apply the pig weight-history database migrations/);
});
