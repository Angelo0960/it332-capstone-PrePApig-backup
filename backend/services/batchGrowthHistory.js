const isDateOnly = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const isLaterRecord = (candidate, current) => {
  const candidateDate = String(candidate.weigh_in_date || '');
  const currentDate = String(current.weigh_in_date || '');
  if (candidateDate !== currentDate) return candidateDate > currentDate;
  const candidateCreatedAt = String(candidate.created_at || '');
  const currentCreatedAt = String(current.created_at || '');
  return candidateCreatedAt > currentCreatedAt
    || (candidateCreatedAt === currentCreatedAt && String(candidate.id || '').localeCompare(String(current.id || '')) > 0);
};

const roundWeight = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

export const buildBatchGrowthHistory = ({
  batches = [],
  pigs = [],
  history = [],
  fromDate = null,
  toDate = null,
} = {}) => {
  const safeBatches = Array.isArray(batches) ? batches : [];
  const safePigs = Array.isArray(pigs) ? pigs : [];
  const safeHistory = Array.isArray(history) ? history : [];
  const batchById = new Map(safeBatches.map((batch) => [String(batch.id), batch]));
  const batchByPig = new Map(safePigs
    .filter((pig) => batchById.has(String(pig.batch_id)))
    .map((pig) => [String(pig.id), String(pig.batch_id)]));
  const latestByPigAgeSource = new Map();

  for (const record of safeHistory) {
    const pigId = String(record?.pig_id || '');
    const batchId = batchByPig.get(pigId);
    const date = record?.weigh_in_date;
    const ageDays = record?.age_days === null || record?.age_days === undefined || record?.age_days === ''
      ? Number.NaN
      : Number(record.age_days);
    const weight = record?.recorded_weight === null || record?.recorded_weight === undefined || record?.recorded_weight === ''
      ? Number.NaN
      : Number(record.recorded_weight);
    if (!batchId || !isDateOnly(date) || !Number.isSafeInteger(ageDays) || ageDays < 0
      || !Number.isFinite(weight) || weight < 0) continue;
    if (fromDate && date < fromDate) continue;
    if (toDate && date > toDate) continue;
    if (record.is_baseline && record.baseline_source !== 'batch_start') continue;

    const weightSource = record.is_baseline && record.baseline_source === 'batch_start'
      ? 'baseline'
      : String(record.record_source || '').toLowerCase() === 'feed_calculated'
        ? 'estimated'
        : 'measured';
    const key = `${batchId}\u0000${ageDays}\u0000${weightSource}\u0000${pigId}`;
    const current = latestByPigAgeSource.get(key);
    if (!current || isLaterRecord(record, current.record)) {
      latestByPigAgeSource.set(key, { batchId, ageDays, pigId, weight, record, weightSource });
    }
  }

  const totals = new Map();
  for (const row of latestByPigAgeSource.values()) {
    const key = `${row.batchId}\u0000${row.ageDays}\u0000${row.weightSource}`;
    const aggregate = totals.get(key) || {
      batchId: row.batchId,
      ageDays: row.ageDays,
      weightSource: row.weightSource,
      totalWeight: 0,
      pigIds: new Set(),
    };
    aggregate.totalWeight += row.weight;
    aggregate.pigIds.add(row.pigId);
    totals.set(key, aggregate);
  }

  const data = [...totals.values()].map((aggregate) => ({
    batch_id: aggregate.batchId,
    batch_code: batchById.get(aggregate.batchId)?.batch_code || '',
    age_days: aggregate.ageDays,
    average_weight_kg: roundWeight(aggregate.totalWeight / aggregate.pigIds.size),
    recorded_pig_count: aggregate.pigIds.size,
    weight_source: aggregate.weightSource,
  })).sort((left, right) => (
    left.age_days - right.age_days
    || String(left.batch_id).localeCompare(String(right.batch_id))
    || ({ measured: 0, baseline: 1, estimated: 2 }[left.weight_source] - { measured: 0, baseline: 1, estimated: 2 }[right.weight_source])
  ));

  return {
    batches: safeBatches.map(({ id, batch_code, pig_count, status }) => ({ id, batch_code, pig_count, status })),
    data,
  };
};
