import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildBatchGrowthChartModel, buildBatchGrowthCsvRows } from '../src/utils/batchGrowthChart.js';
import BatchGrowthChart, { GrowthTooltip } from '../src/components/BatchGrowthChart.js';

const batches = [
  { id: 'batch-a', batch_code: 'A' },
  { id: 'batch-b', batch_code: 'B' },
];
const displayNames = new Map([
  ['batch-a', 'Batch 01'],
  ['batch-b', 'Batch 02'],
]);
const history = [
  { batch_id: 'batch-b', batch_code: 'B', age_days: 12, average_weight_kg: 20, recorded_pig_count: 3, weight_source: 'estimated' },
  { batch_id: 'batch-a', batch_code: 'A', age_days: 2, average_weight_kg: 10, recorded_pig_count: 2, weight_source: 'measured' },
  { batch_id: 'batch-a', batch_code: 'A', age_days: 0, average_weight_kg: 9, recorded_pig_count: 2, weight_source: 'baseline' },
  { batch_id: 'batch-a', batch_code: 'A', age_days: 12, average_weight_kg: 15, recorded_pig_count: 2, weight_source: 'measured' },
  { batch_id: 'batch-a', batch_code: 'A', age_days: 12, average_weight_kg: 16, recorded_pig_count: 2, weight_source: 'estimated' },
];

test('builds numeric-age series for each batch and distinguishes estimates', () => {
  const model = buildBatchGrowthChartModel({ history, batches, displayNames });

  assert.deepEqual(model.series.map(({ batchId, name, source, sourceLabel }) => ({
    batchId, name, source, sourceLabel,
  })), [
    { batchId: 'batch-a', name: 'Batch 01 · Measured', source: 'measured', sourceLabel: 'Measured weight' },
    { batchId: 'batch-a', name: 'Batch 01 · Batch-start baseline', source: 'baseline', sourceLabel: 'Verified batch-start baseline' },
    { batchId: 'batch-a', name: 'Batch 01 · Feed-based estimate', source: 'estimated', sourceLabel: 'Feed-based estimate' },
    { batchId: 'batch-b', name: 'Batch 02 · Feed-based estimate', source: 'estimated', sourceLabel: 'Feed-based estimate' },
  ]);
  assert.ok(model.series.every((item) => !item.strokeDasharray));
  assert.notEqual(model.series[0].color, model.series[3].color);
  assert.deepEqual(model.data.map(({ age_days }) => age_days), [0, 2, 12]);
  const ageTwelve = model.data.find(({ age_days }) => age_days === 12);
  assert.deepEqual(ageTwelve, {
    age_days: 12,
    batch_0_measured: 15,
    batch_0_estimated: 16,
    batch_1_estimated: 20,
    samples: { batch_0_measured: 2, batch_0_estimated: 2, batch_1_estimated: 3 },
    sources: {
      batch_0_measured: { batchName: 'Batch 01', weightSource: 'measured', weightSourceLabel: 'Measured weight', averageWeightKg: 15, recordedPigCount: 2 },
      batch_0_estimated: { batchName: 'Batch 01', weightSource: 'estimated', weightSourceLabel: 'Feed-based estimate', averageWeightKg: 16, recordedPigCount: 2 },
      batch_1_estimated: { batchName: 'Batch 02', weightSource: 'estimated', weightSourceLabel: 'Feed-based estimate', averageWeightKg: 20, recordedPigCount: 3 },
    },
  });
});

test('limits growth trend to the selected batch without changing age sort', () => {
  const model = buildBatchGrowthChartModel({ history, batches, displayNames, selectedBatchId: 'batch-b' });

  assert.deepEqual(model.series.map(({ batchId }) => batchId), ['batch-b']);
  assert.deepEqual(model.data, [{
    age_days: 12,
    batch_1_estimated: 20,
    samples: { batch_1_estimated: 3 },
    sources: {
      batch_1_estimated: { batchName: 'Batch 02', weightSource: 'estimated', weightSourceLabel: 'Feed-based estimate', averageWeightKg: 20, recordedPigCount: 3 },
    },
  }]);
});

test('renders requested chart title, subtitle, axes, and measured/estimate legend', () => {
  const model = buildBatchGrowthChartModel({ history, batches, displayNames });
  const html = renderToStaticMarkup(h(BatchGrowthChart, { model, loading: false, available: true }));

  assert.match(html, /Pig Growth Trend/);
  assert.match(html, /Average pig weight progression by age \(kg\/pig\)/);
  assert.match(html, /Age \(days\)/);
  assert.match(html, /Average Weight \(kg\/pig\)/);
  assert.match(html, /Batch 01 · Measured/);
  assert.match(html, /Batch 01 · Feed-based estimate/);
  assert.doesNotMatch(html, /Batch 01 · FCR estimate/);
  assert.match(html, /Batch 01 · Batch-start baseline/);
  assert.match(html, /All series use solid lines/i);
  assert.match(html, /border-bottom:2px solid/);
  assert.doesNotMatch(html, /border-bottom:2px dashed/);
  assert.match(html, /verified batch-start baselines/i);
  assert.match(html, /FCR-based estimates are derived from recorded feed usage and are not physical weigh-ins/i);
});

test('tooltip identifies batch, age, average weight, and source', () => {
  const model = buildBatchGrowthChartModel({ history, batches, displayNames });
  const point = model.data.find(({ age_days }) => age_days === 12);
  const estimate = model.series.find(({ batchId, source }) => batchId === 'batch-a' && source === 'estimated');
  const html = renderToStaticMarkup(h(GrowthTooltip, {
    active: true,
    label: 12,
    payload: [{ dataKey: estimate.dataKey, value: point[estimate.dataKey], color: estimate.color, name: estimate.name, payload: point }],
  }));

  assert.match(html, /Batch 01/);
  assert.match(html, /12 days/);
  assert.match(html, /16\.00 kg\/pig/);
  assert.match(html, /Feed-based estimate/);
});

test('exports growth points with age, average, batch, and source columns', () => {
  const model = buildBatchGrowthChartModel({ history, batches, displayNames });
  assert.deepEqual(buildBatchGrowthCsvRows(model), [
    ['Batch Name', 'Age (days)', 'Average Weight (kg/pig)', 'Weight Source', 'Recorded Pig Count'],
    ['Batch 01', 0, 9, 'Verified batch-start baseline', 2],
    ['Batch 01', 2, 10, 'Measured weight', 2],
    ['Batch 01', 12, 15, 'Measured weight', 2],
    ['Batch 01', 12, 16, 'Feed-based estimate', 2],
    ['Batch 02', 12, 20, 'Feed-based estimate', 3],
  ]);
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
