import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildBatchGrowthChartModel } from '../src/utils/batchGrowthChart.js';
import BatchGrowthChart from '../src/components/BatchGrowthChart.js';

const batches = [
  { id: 'batch-a', batch_code: 'A' },
  { id: 'batch-b', batch_code: 'B' },
];
const displayNames = new Map([
  ['batch-a', 'Batch 01'],
  ['batch-b', 'Batch 02'],
]);
const history = [
  { date: '2026-01-03', batch_id: 'batch-b', average_weight_kg: 20, recorded_pig_count: 3 },
  { date: '2026-01-01', batch_id: 'batch-a', average_weight_kg: 10, recorded_pig_count: 2 },
  { date: '2026-01-03', batch_id: 'batch-a', average_weight_kg: 15, recorded_pig_count: 2 },
];

test('builds chronologically ordered batch series without interpolating missing dates', () => {
  const model = buildBatchGrowthChartModel({ history, batches, displayNames });

  assert.deepEqual(model.series.map(({ batchId, name }) => ({ batchId, name })), [
    { batchId: 'batch-a', name: 'Batch 01' },
    { batchId: 'batch-b', name: 'Batch 02' },
  ]);
  assert.deepEqual(model.data, [
    { date: '2026-01-01', batch_batcha: 10, samples: { batch_batcha: 2 } },
    { date: '2026-01-03', batch_batchb: 20, batch_batcha: 15, samples: { batch_batchb: 3, batch_batcha: 2 } },
  ]);
});

test('limits the growth graph to a selected batch', () => {
  const model = buildBatchGrowthChartModel({ history, batches, displayNames, selectedBatchId: 'batch-b' });

  assert.deepEqual(model.series.map(({ batchId }) => batchId), ['batch-b']);
  assert.deepEqual(model.data, [
    { date: '2026-01-03', batch_batchb: 20, samples: { batch_batchb: 3 } },
  ]);
});

test('renders batch growth labels and the measured-sample caveat', () => {
  const model = buildBatchGrowthChartModel({ history, batches, displayNames });
  const html = renderToStaticMarkup(h(BatchGrowthChart, { model, loading: false, available: true }));

  assert.match(html, /Pig Growth by Batch/);
  assert.match(html, /Average recorded weight per pig/);
  assert.match(html, /Batch 01/);
  assert.match(html, /Batch 02/);
  assert.match(html, /Each date averages only pigs with recorded weights on that date/);
  assert.match(html, /feed-derived estimates and unverified legacy baselines are excluded/i);
});

test('renders a no-history state without substituting current batch weights', () => {
  const html = renderToStaticMarkup(h(BatchGrowthChart, {
    model: { series: [], data: [] },
    loading: false,
    available: true,
  }));

  assert.match(html, /No recorded weight history is available/);
  assert.match(html, /Current weights are not treated as historical growth/);
});
