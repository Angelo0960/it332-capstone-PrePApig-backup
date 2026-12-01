const colors = ['#2563eb', '#e11d48', '#059669', '#9333ea', '#d97706', '#0891b2', '#4f46e5', '#65a30d'];
const keyForBatch = (id) => `batch_${String(id || '').replace(/[^a-zA-Z0-9]/g, '')}`;

export const buildBatchGrowthChartModel = ({
  history = [],
  batches = [],
  displayNames = new Map(),
  selectedBatchId = null,
} = {}) => {
  const safeBatches = Array.isArray(batches) ? batches : [];
  const allowedBatches = safeBatches.filter((batch) => (
    selectedBatchId == null || String(batch.id) === String(selectedBatchId)
  ));
  const batchMap = new Map(allowedBatches.map((batch, index) => [String(batch.id), {
    batchId: String(batch.id),
    dataKey: keyForBatch(batch.id),
    name: displayNames.get(String(batch.id)) || batch.batch_code || 'Batch',
    color: colors[index % colors.length],
  }]));
  const byDate = new Map();
  const batchesWithData = new Set();

  for (const row of Array.isArray(history) ? history : []) {
    const series = batchMap.get(String(row?.batch_id || ''));
    const value = row?.average_weight_kg === null || row?.average_weight_kg === undefined || row?.average_weight_kg === ''
      ? Number.NaN
      : Number(row.average_weight_kg);
    const sampleCount = Number(row?.recorded_pig_count);
    const date = typeof row?.date === 'string' ? row.date : '';
    if (!series || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(value) || value < 0
      || !Number.isSafeInteger(sampleCount) || sampleCount < 1) continue;

    const point = byDate.get(date) || { date, samples: {} };
    point[series.dataKey] = value;
    point.samples[series.dataKey] = sampleCount;
    byDate.set(date, point);
    batchesWithData.add(series.batchId);
  }

  return {
    series: [...batchMap.values()].filter((series) => batchesWithData.has(series.batchId)),
    data: [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date)),
  };
};
