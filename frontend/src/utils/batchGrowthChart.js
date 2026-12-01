const colors = ['#2563eb', '#e11d48', '#059669', '#9333ea', '#d97706', '#0891b2', '#4f46e5', '#65a30d'];

const measuredLabel = 'Measured weight';
const baselineLabel = 'Verified batch-start baseline';
const estimatedLabel = 'Feed-based estimate';

const colorForBatch = (index) => (
  colors[index] || `hsl(${Math.round((index * 137.508) % 360)} 68% 42%)`
);

export const buildBatchGrowthChartModel = ({
  history = [],
  batches = [],
  displayNames = new Map(),
  selectedBatchId = null,
} = {}) => {
  const safeBatches = Array.isArray(batches) ? batches : [];
  const safeHistory = Array.isArray(history) ? history : [];

  const allowedBatches = safeBatches
    .map((batch, index) => ({ ...batch, index }))
    .filter((batch) =>
      selectedBatchId == null ||
      String(batch.id) === String(selectedBatchId)
    );

  const series = [];
  const pointByAge = new Map();

  for (const batch of allowedBatches) {
    const batchId = String(batch.id);
    const batchName = displayNames.get(batchId) || batch.batch_code || 'Batch';
    const color = colorForBatch(batch.index);

    for (const source of ['measured', 'baseline', 'estimated']) {
      const dataKey = `batch_${batch.index}_${source}`;

      const sourceRows = safeHistory.filter((row) => (
        String(row?.batch_id || '') === batchId &&
        row?.weight_source === source
      ));

      if (sourceRows.length === 0) continue;

      const sourceLabel = source === 'estimated'
        ? estimatedLabel
        : source === 'baseline'
          ? baselineLabel
          : measuredLabel;

      series.push({
        batchId,
        batchName,
        name: batchName,
        color,
        dataKey,
        source,
        sourceLabel,
      });

      for (const row of sourceRows) {
        const ageDays =
          row?.age_days === null ||
          row?.age_days === undefined ||
          row?.age_days === ''
            ? Number.NaN
            : Number(row.age_days);

        const value =
          row?.average_weight_kg === null ||
          row?.average_weight_kg === undefined ||
          row?.average_weight_kg === ''
            ? Number.NaN
            : Number(row.average_weight_kg);

        const sampleCount = Number(row?.recorded_pig_count);

        if (
          !Number.isSafeInteger(ageDays) ||
          ageDays < 0 ||
          !Number.isFinite(value) ||
          value < 0 ||
          !Number.isSafeInteger(sampleCount) ||
          sampleCount < 1
        ) continue;

        const point = pointByAge.get(ageDays) || {
          age_days: ageDays,
          samples: {},
          sources: {},
        };

        point[dataKey] = value;
        point.samples[dataKey] = sampleCount;

        point.sources[dataKey] = {
          batchName,
          weightSource: source,
          weightSourceLabel: sourceLabel,
          averageWeightKg: value,
          recordedPigCount: sampleCount,
        };

        pointByAge.set(ageDays, point);
      }
    }
  }

  const data = [...pointByAge.values()]
    .sort((left, right) => left.age_days - right.age_days);

  const hasDataKeys = new Set(
    data.flatMap((point) => Object.keys(point.sources))
  );

  return {
    series: series.filter((item) => hasDataKeys.has(item.dataKey)),
    data,
  };
};

export const buildBatchGrowthCsvRows = (model = {}) => {
  const seriesByKey = new Map(
    (Array.isArray(model.series) ? model.series : [])
      .map((series) => [series.dataKey, series])
  );

  const rows = [[
    'Batch Name',
    'Age (days)',
    'Average Weight (kg/pig)',
    'Weight Source',
    'Recorded Pig Count',
  ]];

  for (const point of Array.isArray(model.data) ? model.data : []) {
    for (const [dataKey, source] of Object.entries(point.sources || {})) {
      const series = seriesByKey.get(dataKey);

      if (!series) continue;

      rows.push([
        series.batchName,
        point.age_days,
        source.averageWeightKg,
        series.sourceLabel,
        source.recordedPigCount,
      ]);
    }
  }

  return rows;
};

export const csvCell = (value) => {
  const text = value === null || value === undefined
    ? ''
    : String(value);

  return /[",\r\n]/.test(text)
    ? `"${text.replace(/"/g, '""')}"`
    : text;
};