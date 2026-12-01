const isDateOnly = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const isLaterRecord = (candidate, current) => (
  String(candidate.created_at || '').localeCompare(String(current.created_at || '')) > 0
  || (String(candidate.created_at || '') === String(current.created_at || '')
    && String(candidate.id || '').localeCompare(String(current.id || '')) > 0)
);

const roundWeight = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

export const buildBatchGrowthHistory = ({ batches = [], pigs = [], history = [] } = {}) => {
  const safeBatches = Array.isArray(batches) ? batches : [];
  const safePigs = Array.isArray(pigs) ? pigs : [];
  const safeHistory = Array.isArray(history) ? history : [];
  const batchById = new Map(safeBatches.map((batch) => [String(batch.id), batch]));
  const batchByPig = new Map(safePigs
    .filter((pig) => batchById.has(String(pig.batch_id)))
    .map((pig) => [String(pig.id), String(pig.batch_id)]));
  const latestByPigDate = new Map();

  for (const record of safeHistory) {
    const pigId = String(record?.pig_id || '');
    const batchId = batchByPig.get(pigId);
    const date = record?.weigh_in_date;
    const weight = record?.recorded_weight === null || record?.recorded_weight === undefined || record?.recorded_weight === ''
      ? Number.NaN
      : Number(record.recorded_weight);
    if (!batchId || !isDateOnly(date) || !Number.isFinite(weight) || weight < 0) continue;
    if (String(record.record_source || '').toLowerCase() === 'feed_calculated') continue;
    if (record.is_baseline && record.baseline_source !== 'batch_start') continue;

    const key = `${batchId}\u0000${date}\u0000${pigId}`;
    const current = latestByPigDate.get(key);
    if (!current || isLaterRecord(record, current.record)) {
      latestByPigDate.set(key, { batchId, date, pigId, weight, record });
    }
  }

  const totals = new Map();
  for (const row of latestByPigDate.values()) {
    const key = `${row.date}\u0000${row.batchId}`;
    const aggregate = totals.get(key) || { date: row.date, batchId: row.batchId, totalWeight: 0, pigIds: new Set() };
    aggregate.totalWeight += row.weight;
    aggregate.pigIds.add(row.pigId);
    totals.set(key, aggregate);
  }

  const data = [...totals.values()].map((aggregate) => ({
    date: aggregate.date,
    batch_id: aggregate.batchId,
    batch_code: batchById.get(aggregate.batchId)?.batch_code || '',
    average_weight_kg: roundWeight(aggregate.totalWeight / aggregate.pigIds.size),
    recorded_pig_count: aggregate.pigIds.size,
  })).sort((left, right) => (
    left.date.localeCompare(right.date)
    || String(left.batch_id).localeCompare(String(right.batch_id))
  ));

  return {
    batches: safeBatches.map(({ id, batch_code, pig_count, status }) => ({ id, batch_code, pig_count, status })),
    data,
  };
};
