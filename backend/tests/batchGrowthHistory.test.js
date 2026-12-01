import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBatchGrowthHistory } from '../services/batchGrowthHistory.js';

const batches = [
  { id: 'batch-a', batch_code: 'A', pig_count: 2, status: 'Active' },
  { id: 'batch-b', batch_code: 'B', pig_count: 1, status: 'Sold' },
];
const pigs = [
  { id: 'pig-1', batch_id: 'batch-a' },
  { id: 'pig-2', batch_id: 'batch-a' },
  { id: 'pig-3', batch_id: 'batch-b' },
];

test('groups latest per-pig weights by batch, stored age, and source within the date range', () => {
  const result = buildBatchGrowthHistory({
    batches,
    pigs,
    fromDate: '2026-01-01',
    toDate: '2026-01-03',
    history: [
      { id: 'h1', pig_id: 'pig-1', weigh_in_date: '2026-01-01', age_days: 10, recorded_weight: '10', is_baseline: true, baseline_source: 'batch_start', created_at: '2026-01-01T00:00:00Z' },
      { id: 'h2', pig_id: 'pig-2', weigh_in_date: '2026-01-01', age_days: 10, recorded_weight: '12', is_baseline: true, baseline_source: 'batch_start', created_at: '2026-01-01T00:00:00Z' },
      { id: 'h3', pig_id: 'pig-1', weigh_in_date: '2026-01-02', age_days: 10, recorded_weight: '11', is_baseline: false, created_at: '2026-01-02T08:00:00Z' },
      { id: 'h13', pig_id: 'pig-1', weigh_in_date: '2026-01-01', age_days: 10, recorded_weight: '10.5', is_baseline: false, created_at: '2026-01-05T12:00:00Z' },
      { id: 'h4', pig_id: 'pig-1', weigh_in_date: '2026-01-03', age_days: 12, recorded_weight: '14', is_baseline: false, created_at: '2026-01-03T08:00:00Z' },
      { id: 'h5', pig_id: 'pig-1', weigh_in_date: '2026-01-03', age_days: 12, recorded_weight: '15', is_baseline: false, created_at: '2026-01-03T10:00:00Z' },
      { id: 'h6', pig_id: 'pig-2', weigh_in_date: '2026-01-03', age_days: 12, recorded_weight: '16', is_baseline: false, created_at: '2026-01-03T09:00:00Z' },
      { id: 'h7', pig_id: 'pig-1', weigh_in_date: '2026-01-03', age_days: 12, recorded_weight: '15.5', record_source: 'feed_calculated' },
      { id: 'h8', pig_id: 'pig-2', weigh_in_date: '2026-01-03', age_days: 12, recorded_weight: '17.5', record_source: 'feed_calculated' },
      { id: 'h9', pig_id: 'pig-3', weigh_in_date: '2026-01-03', age_days: 2, recorded_weight: '9' },
      { id: 'h10', pig_id: 'pig-1', weigh_in_date: '2026-01-04', age_days: 13, recorded_weight: '18', record_source: 'feed_calculated' },
      { id: 'h11', pig_id: 'pig-2', weigh_in_date: '2025-12-31', age_days: 9, recorded_weight: '8', is_baseline: true, baseline_source: 'legacy_snapshot' },
      { id: 'h12', pig_id: 'orphan', weigh_in_date: '2026-01-03', age_days: 12, recorded_weight: '100' },
    ],
  });

  assert.deepEqual(result.data, [
    { batch_id: 'batch-b', batch_code: 'B', age_days: 2, average_weight_kg: 9, recorded_pig_count: 1, weight_source: 'measured' },
    { batch_id: 'batch-a', batch_code: 'A', age_days: 10, average_weight_kg: 11, recorded_pig_count: 1, weight_source: 'measured' },
    { batch_id: 'batch-a', batch_code: 'A', age_days: 10, average_weight_kg: 11, recorded_pig_count: 2, weight_source: 'baseline' },
    { batch_id: 'batch-a', batch_code: 'A', age_days: 12, average_weight_kg: 15.5, recorded_pig_count: 2, weight_source: 'measured' },
    { batch_id: 'batch-a', batch_code: 'A', age_days: 12, average_weight_kg: 16.5, recorded_pig_count: 2, weight_source: 'estimated' },
  ]);
  assert.deepEqual(result.batches.map(({ id, status }) => ({ id, status })), [
    { id: 'batch-a', status: 'Active' },
    { id: 'batch-b', status: 'Sold' },
  ]);
});

test('returns empty growth history without fabricating points from current weights', () => {
  assert.deepEqual(buildBatchGrowthHistory({ batches, pigs, history: [] }), {
    batches,
    data: [],
  });
});
