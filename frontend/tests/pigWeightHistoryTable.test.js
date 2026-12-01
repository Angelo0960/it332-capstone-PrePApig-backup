import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import PigWeightHistoryTable from '../src/components/PigWeightHistoryTable.js';
import * as pigWeightHistory from '../src/utils/pigWeightHistory.js';

const render = (pig) => renderToStaticMarkup(createElement(PigWeightHistoryTable, { pig }));

test('renders the selected pig weigh-ins newest-first in an accessible table', () => {
  const markup = render({
    id: 'pig-17',
    pig_identifier: 'PIG-017-001',
    weight: 32.5,
    weight_history: [
      { id: 'latest', weigh_in_date: '2026-11-20', age_days: 139, recorded_weight: 32.5 },
      { id: 'baseline', weigh_in_date: '2026-11-01', age_days: 120, recorded_weight: 25, is_baseline: true, baseline_source: 'batch_start' },
    ],
  });

  assert.match(markup, /<table\b/);
  assert.match(markup, /Weight history for pig PIG-017-001/);
  for (const heading of ['Weigh-in date', 'Age', 'Weight', 'Change']) {
    assert.match(markup, new RegExp(`<th[^>]*>${heading}</th>`));
  }
  assert.doesNotMatch(markup, /<th[^>]*>Record type<\/th>/);
  assert.doesNotMatch(markup, /Batch start weight baseline|Baseline snapshot|Recorded weigh-in/);
  assert.ok(markup.indexOf('2026-11-20') < markup.indexOf('2026-11-01'));
  assert.match(markup, /25\.00 kg/);
  assert.match(markup, /32\.50 kg/);
  assert.match(markup, /\+7\.50 kg/);
});

test('uses the standardized Pig ID in the accessible history caption without exposing the UUID', () => {
  const markup = render({
    id: '4d9f881e-121f-41ef-a9ce-33a189ba04b3',
    pig_identifier: 'PIG-003-001',
    weight_history: [
      { id: 'history-row', weigh_in_date: '2026-11-20', age_days: 139, recorded_weight: 32.5 },
    ],
  });

  assert.match(markup, /Weight history for pig PIG-003-001/);
  assert.doesNotMatch(markup, /4d9f881e-121f-41ef-a9ce-33a189ba04b3/);
});

test('identifies feed-calculated weight rows without adding a record-type column', () => {
  const markup = render({
    id: 'pig-22',
    weight_history: [
      { id: 'feed-usage', weigh_in_date: '2026-11-25', age_days: 143, recorded_weight: 31, record_source: 'feed_calculated' },
      { id: 'baseline', weigh_in_date: '2026-11-20', age_days: 138, recorded_weight: 30, is_baseline: true, baseline_source: 'batch_start' },
    ],
  });

  assert.match(markup, /31\.00 kg/);
  assert.match(markup, /\+1\.00 kg/);
  assert.match(markup, /title="Estimated from recorded feed usage; not a physical weigh-in\."/);
  assert.match(markup, /aria-label="31\.00 kg, estimated from recorded feed usage; not a physical weigh-in\."/);
  assert.doesNotMatch(markup, /<th[^>]*>Record type<\/th>/);
});

test('shows the newest ten weigh-ins first with pagination controls', () => {
  const weightHistory = Array.from({ length: 12 }, (_, index) => {
    const day = String(index + 1).padStart(2, '0');
    return {
      id: `record-${day}`,
      weigh_in_date: `2026-11-${day}`,
      age_days: 100 + index,
      recorded_weight: 20 + index,
    };
  });
  const markup = render({ id: 'pig-21', weight_history: weightHistory });

  assert.match(markup, /Showing 1–10 of 12 weigh-ins/);
  assert.match(markup, /Page 1 of 2/);
  assert.ok(markup.indexOf('2026-11-12') < markup.indexOf('2026-11-03'));
  assert.doesNotMatch(markup, /2026-11-02|2026-11-01/);
  assert.match(markup, /Previous page[^>]*disabled/);
  assert.match(markup, /Next page/);
});

test('paginates already newest-first rows and clamps the requested page', () => {
  const paginate = pigWeightHistory.paginatePigWeightHistoryRows;
  assert.equal(typeof paginate, 'function');

  const rows = Array.from({ length: 12 }, (_, index) => ({ id: `record-${12 - index}` }));
  const firstPage = paginate(rows, 1, 10);
  const secondPage = paginate(rows, 2, 10);
  const clampedPage = paginate(rows, 99, 10);

  assert.deepEqual(firstPage.rows.map((row) => row.id), [
    'record-12', 'record-11', 'record-10', 'record-9', 'record-8',
    'record-7', 'record-6', 'record-5', 'record-4', 'record-3',
  ]);
  assert.deepEqual(secondPage.rows.map((row) => row.id), ['record-2', 'record-1']);
  assert.equal(secondPage.page, 2);
  assert.equal(secondPage.pageCount, 2);
  assert.equal(clampedPage.page, 2);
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
