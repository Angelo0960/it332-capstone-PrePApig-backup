import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBatchGrowthHistory } from '../services/batchGrowthHistory.js';

const batches = [
  { id: 'batch-a', batch_code: 'A', pig_count: 2, status: 'Active' },
  { id: 'batch-b', batch_code: 'B', pig_count: 1, status: 'Active' },
];
const pigs = [
  { id: 'pig-1', batch_id: 'batch-a' },
  { id: 'pig-2', batch_id: 'batch-a' },
  { id: 'pig-3', batch_id: 'batch-b' },
];

test('builds daily average pig weight per batch from valid measured and verified baseline records', () => {
  const result = buildBatchGrowthHistory({ batches, pigs, history: [
    { id: 'h1', pig_id: 'pig-1', weigh_in_date: '2026-01-01', recorded_weight: '10', is_baseline: true, baseline_source: 'batch_start', created_at: '2026-01-01T00:00:00Z' },
    { id: 'h2', pig_id: 'pig-2', weigh_in_date: '2026-01-01', recorded_weight: '12', is_baseline: true, baseline_source: 'batch_start', created_at: '2026-01-01T00:00:00Z' },
    { id: 'h3', pig_id: 'pig-1', weigh_in_date: '2026-01-03', recorded_weight: '14', is_baseline: false, created_at: '2026-01-03T08:00:00Z' },
    { id: 'h4', pig_id: 'pig-1', weigh_in_date: '2026-01-03', recorded_weight: '15', is_baseline: false, created_at: '2026-01-03T10:00:00Z' },
    { id: 'h5', pig_id: 'pig-2', weigh_in_date: '2026-01-03', recorded_weight: '16', is_baseline: false, created_at: '2026-01-03T09:00:00Z' },
    { id: 'h6', pig_id: 'pig-1', weigh_in_date: '2026-01-04', recorded_weight: '15.5', record_source: 'feed_calculated' },
    { id: 'h7', pig_id: 'pig-2', weigh_in_date: '2025-12-31', recorded_weight: '8', is_baseline: true, baseline_source: 'legacy_snapshot' },
    { id: 'h8', pig_id: 'orphan', weigh_in_date: '2026-01-03', recorded_weight: '100' },
  ] });

  assert.deepEqual(result.data, [
    { date: '2026-01-01', batch_id: 'batch-a', batch_code: 'A', average_weight_kg: 11, recorded_pig_count: 2 },
    { date: '2026-01-03', batch_id: 'batch-a', batch_code: 'A', average_weight_kg: 15.5, recorded_pig_count: 2 },
  ]);
  assert.deepEqual(result.batches.map(({ id, batch_code }) => ({ id, batch_code })), [
    { id: 'batch-a', batch_code: 'A' },
    { id: 'batch-b', batch_code: 'B' },
  ]);
});

test('returns empty growth history without fabricating points from current weights', () => {
  assert.deepEqual(buildBatchGrowthHistory({ batches, pigs, history: [] }), {
    batches,
    data: [],
  });
});
