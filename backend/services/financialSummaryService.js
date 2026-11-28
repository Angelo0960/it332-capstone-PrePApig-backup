const round = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const numeric = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const nonNegative = (value) => numeric(value) && Number(value) >= 0;

const total = (rows, getValue) => {
  let sum = 0;
  for (const row of rows) {
    const value = getValue(row);
    if (!nonNegative(value)) return null;
    sum += Number(value);
  }
  return round(sum);
};

const snapshotWeight = (batch, pigs) => {
  const expected = Number(batch.pig_count);
  const rows = pigs.filter((pig) => String(pig.batch_id) === String(batch.id));
  if (!Number.isSafeInteger(expected) || expected <= 0 || rows.length !== expected) return null;
  if (!rows.every((pig) => nonNegative(pig.weight))) return null;
  return round(rows.reduce((sum, pig) => sum + Number(pig.weight), 0));
};

export const calculateFinancialSummary = ({
  sales = [],
  salesAvailable = true,
  expenses = [],
  feedRecords = [],
  vaccinationRecords = [],
  batches = [],
  pigs = [],
  selectedPricePerKg = null,
  referencePricePerKg = null,
  priceSource = null,
}) => {
  const actualRevenue = salesAvailable ? total(sales, (row) => row.revenue) : null;
  const recordedExpenses = total(expenses, (row) => row.amount);
  const recordedProfit = actualRevenue === null || recordedExpenses === null
    ? null
    : round(actualRevenue - recordedExpenses);

  const missingFeedCostCount = feedRecords.filter((row) => (
    !nonNegative(row.quantity_kg) || !nonNegative(row.unit_price_at_usage)
  )).length;
  const feedUsageCost = missingFeedCostCount
    ? null
    : round(feedRecords.reduce((sum, row) => sum + Number(row.quantity_kg) * Number(row.unit_price_at_usage), 0));

  const missingVaccineCostCount = vaccinationRecords.filter((row) => {
    const dosage = Number(row.dosage);
    return !numeric(row.dosage) || !Number.isSafeInteger(dosage) || dosage <= 0
      || !nonNegative(row.price_per_dose_at_usage);
  }).length;
  const vaccineUsageCost = missingVaccineCostCount
    ? null
    : round(vaccinationRecords.reduce((sum, row) => sum + Number(row.dosage) * Number(row.price_per_dose_at_usage), 0));

  const totalRecordedCosts = recordedExpenses === null || feedUsageCost === null || vaccineUsageCost === null
    ? null
    : round(recordedExpenses + feedUsageCost + vaccineUsageCost);

  const activeBatches = batches.filter((batch) => String(batch.status || '').trim().toLowerCase() === 'active');
  const weights = activeBatches.map((batch) => snapshotWeight(batch, pigs));
  const standingWeightKg = activeBatches.length > 0 && weights.every((weight) => weight !== null)
    ? round(weights.reduce((sum, weight) => sum + weight, 0))
    : null;
  const valuationRows = activeBatches.map((batch, index) => {
    const selected = nonNegative(selectedPricePerKg) && Number(selectedPricePerKg) > 0
      ? Number(selectedPricePerKg)
      : null;
    const recorded = nonNegative(batch.sale_price_per_kg) && Number(batch.sale_price_per_kg) > 0
      ? Number(batch.sale_price_per_kg)
      : null;
    const reference = nonNegative(referencePricePerKg) && Number(referencePricePerKg) > 0
      ? Number(referencePricePerKg)
      : null;
    const pricePerKg = selected ?? recorded ?? reference;
    const basis = selected !== null
      ? `selected market price${priceSource ? `: ${priceSource}` : ''}`
      : recorded !== null ? 'recorded batch sale price'
        : reference !== null ? 'provincial reference price' : null;
    return {
      weightKg: weights[index],
      pricePerKg,
      basis,
      value: weights[index] !== null && pricePerKg !== null ? round(weights[index] * pricePerKg) : null,
    };
  });
  const standingValueAvailable = valuationRows.length > 0 && valuationRows.every((row) => row.value !== null);
  const standingValue = standingValueAvailable
    ? round(valuationRows.reduce((sum, row) => sum + row.value, 0))
    : null;
  const priceBases = [...new Set(valuationRows.map((row) => row.basis).filter(Boolean))];
  const priceBasis = priceBases.length === 1 ? priceBases[0] : priceBases.length > 1 ? 'mixed batch price bases' : null;
  const standingValueLessCosts = standingValue === null || totalRecordedCosts === null
    ? null
    : round(standingValue - totalRecordedCosts);

  return {
    actualRevenue,
    recordedExpenses,
    recordedProfit,
    feedUsageCost,
    vaccineUsageCost,
    totalRecordedCosts,
    standingWeightKg,
    standingValue,
    standingValueLessCosts,
    pricePerKg: priceBases.length === 1 && valuationRows.every((row) => row.pricePerKg !== null)
      && valuationRows.every((row) => row.pricePerKg === valuationRows[0]?.pricePerKg)
      ? valuationRows[0]?.pricePerKg ?? null
      : null,
    priceBasis,
    missingFeedCostCount,
    missingVaccineCostCount,
    standingValueAvailable,
    totalRecordedCostsAvailable: totalRecordedCosts !== null,
  };
};

export const buildFinancialSnapshotRecord = ({
  ownerId,
  from,
  to,
  batchId = null,
  selectedPricePerKg = null,
  referencePricePerKg = null,
  priceSource = null,
  summary,
}) => ({
  owner_id: ownerId,
  from_date: from,
  to_date: to,
  batch_id: batchId,
  scope_key: JSON.stringify([
    from,
    to,
    batchId || 'all',
    selectedPricePerKg === null ? null : Number(selectedPricePerKg).toFixed(2),
    referencePricePerKg === null ? null : Number(referencePricePerKg).toFixed(2),
    priceSource || null,
  ]),
  selected_price_per_kg: selectedPricePerKg,
  reference_price_per_kg: referencePricePerKg,
  price_source: priceSource,
  actual_revenue: summary.actualRevenue,
  recorded_expenses: summary.recordedExpenses,
  recorded_profit: summary.recordedProfit,
  feed_usage_cost: summary.feedUsageCost,
  vaccine_usage_cost: summary.vaccineUsageCost,
  total_recorded_costs: summary.totalRecordedCosts,
  standing_weight_kg: summary.standingWeightKg,
  standing_value: summary.standingValue,
  standing_value_less_costs: summary.standingValueLessCosts,
  price_per_kg: summary.pricePerKg,
  price_basis: summary.priceBasis,
  missing_feed_cost_count: summary.missingFeedCostCount,
  missing_vaccine_cost_count: summary.missingVaccineCostCount,
  sales_available: summary.actualRevenue !== null,
  standing_value_available: summary.standingValueAvailable,
  total_recorded_costs_available: summary.totalRecordedCostsAvailable,
  updated_at: new Date().toISOString(),
});

const snapshotNumber = (value) => value === null || value === undefined ? null : Number(value);

export const financialSummaryFromSnapshot = (row) => ({
  actualRevenue: snapshotNumber(row.actual_revenue),
  recordedExpenses: snapshotNumber(row.recorded_expenses),
  recordedProfit: snapshotNumber(row.recorded_profit),
  feedUsageCost: snapshotNumber(row.feed_usage_cost),
  vaccineUsageCost: snapshotNumber(row.vaccine_usage_cost),
  totalRecordedCosts: snapshotNumber(row.total_recorded_costs),
  standingWeightKg: snapshotNumber(row.standing_weight_kg),
  standingValue: snapshotNumber(row.standing_value),
  standingValueLessCosts: snapshotNumber(row.standing_value_less_costs),
  pricePerKg: snapshotNumber(row.price_per_kg),
  priceBasis: row.price_basis || null,
  missingFeedCostCount: Number(row.missing_feed_cost_count || 0),
  missingVaccineCostCount: Number(row.missing_vaccine_cost_count || 0),
  standingValueAvailable: Boolean(row.standing_value_available),
  totalRecordedCostsAvailable: Boolean(row.total_recorded_costs_available),
  storedAt: row.updated_at,
});

export const saveFinancialSnapshot = async (storage, record) => {
  const { data, error } = await storage
    .from('financial_report_snapshots')
    .upsert(record, { onConflict: 'owner_id,scope_key' })
    .select('*')
    .single();
  if (error) throw error;
  if (!data) throw new Error('Financial summary snapshot was not returned after save');
  return data;
};
