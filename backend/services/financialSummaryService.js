import { aggregateFinancialCosts } from './financialAggregationService.js';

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
  inventoryPurchases = [],
  feedRecords = [],
  vaccinationRecords = [],
  batches = [],
  pigs = [],
  selectedPricePerKg = null,
  referencePricePerKg = null,
  priceSource = null,
  costsAttributableToActivePigs = false,
}) => {
  const actualRevenue = salesAvailable ? total(sales, (row) => row.revenue) : null;
  const costs = aggregateFinancialCosts({ expenses, feedRecords, vaccinationRecords, inventoryPurchases });
  const recordedExpenses = costs.recordedExpenses;
  const recordedProfit = actualRevenue === null || recordedExpenses === null
    ? null
    : round(actualRevenue - recordedExpenses);
  const recordedCashFlow = recordedProfit;
  const soldPigCount = salesAvailable
    ? total(sales, (row) => row.pig_count)
    : null;
  const feedUsageCost = costs.feedUsageCost;
  const vaccineUsageCost = costs.vaccineUsageCost;
  const pigAcquisitionCost = costs.pigAcquisitionCost;
  const totalRecordedCosts = costs.totalOperatingCosts;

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
  const activePigCount = activeBatches.length > 0
    && activeBatches.every((batch) => Number.isSafeInteger(Number(batch.pig_count)) && Number(batch.pig_count) >= 0)
    ? activeBatches.reduce((sum, batch) => sum + Number(batch.pig_count), 0)
    : null;
  const sharePct = (amount, denominator) => amount === null || denominator === null || denominator <= 0
    ? null
    : round((amount / denominator) * 100);
  const standingValueMarginPct = sharePct(standingValueLessCosts, standingValue);
  const costToStandingValuePct = sharePct(totalRecordedCosts, standingValue);
  const standingValueToCostRatio = totalRecordedCosts === null || totalRecordedCosts <= 0 || standingValue === null
    ? null
    : round(standingValue / totalRecordedCosts);
  const feedCostContributionPct = sharePct(feedUsageCost, totalRecordedCosts);
  const vaccineCostContributionPct = sharePct(vaccineUsageCost, totalRecordedCosts);
  const otherCostContributionPct = sharePct(costs.operationalRecordedExpenses, totalRecordedCosts);
  const costPerActivePigPhp = costsAttributableToActivePigs && activePigCount > 0 && totalRecordedCosts !== null
    ? round(totalRecordedCosts / activePigCount)
    : null;
  const costPerKgPhp = costsAttributableToActivePigs && standingWeightKg > 0 && totalRecordedCosts !== null
    ? round(totalRecordedCosts / standingWeightKg)
    : null;
  const periodCostRecoveryPricePerKg = costPerKgPhp;
  const valuationChangePerPhpPerKg = standingWeightKg;
  const baseMarketPrice = priceBases.length === 1 && valuationRows.every((row) => row.pricePerKg !== null)
    ? valuationRows[0]?.pricePerKg ?? null
    : null;
  const marketPriceSensitivity = standingWeightKg === null || baseMarketPrice === null
    ? null
    : {
      valuationChangePerPhpPerKg,
      scenarios: [-10, -5, 5, 10].map((priceChangePct) => {
        const pricePerKg = round(baseMarketPrice * (1 + priceChangePct / 100));
        const estimatedValue = round(standingWeightKg * pricePerKg);
        return {
          priceChangePct,
          pricePerKg,
          estimatedValue,
          valueChangePhp: round(estimatedValue - standingValue),
        };
      }),
    };
  const expenseReductionScenarios = totalRecordedCosts === null
    ? []
    : [5, 10, 15].map((reductionPct) => ({
      reductionPct,
      savingsPhp: round(totalRecordedCosts * reductionPct / 100),
      remainingCostsPhp: round(totalRecordedCosts * (1 - reductionPct / 100)),
    }));
  const expenseCategoryContributions = [
    { category: 'Feed consumed', amountPhp: feedUsageCost, contributionPct: feedCostContributionPct },
    { category: 'Vaccines consumed', amountPhp: vaccineUsageCost, contributionPct: vaccineCostContributionPct },
    ...costs.operationalExpenseBreakdown.map((entry) => ({
      category: entry.category,
      amountPhp: entry.amountPhp,
      contributionPct: sharePct(entry.amountPhp, totalRecordedCosts),
    })),
  ];

  return {
    actualRevenue,
    recordedExpenses,
    inventoryPurchaseExpenditure: costs.inventoryPurchaseExpenditure,
    feedPurchaseExpenditure: costs.feedPurchaseExpenditure,
    vaccineRestockingExpenditure: costs.vaccineRestockingExpenditure,
    inventoryPurchaseTransactionCount: costs.inventoryPurchaseTransactionCount,
    inventoryPurchaseTransactions: costs.inventoryPurchaseTransactions,
    missingInventoryPurchaseAmountCount: costs.missingInventoryPurchaseAmountCount,
    operationalRecordedExpenses: costs.operationalRecordedExpenses,
    recordedProfit,
    recordedCashFlow,
    pigAcquisitionCost,
    feedUsageCost,
    vaccineUsageCost,
    totalRecordedCosts,
    totalOperatingCosts: totalRecordedCosts,
    standingWeightKg,
    activePigCount,
    soldPigCount,
    standingValue,
    standingValueLessCosts,
    standingValueMarginPct,
    costToStandingValuePct,
    standingValueToCostRatio,
    feedCostContributionPct,
    vaccineCostContributionPct,
    otherCostContributionPct,
    expenseCategoryContributions,
    costPerActivePigPhp,
    costPerKgPhp,
    periodCostRecoveryPricePerKg,
    valuationChangePerPhpPerKg,
    realizedProfit: null,
    realizedProfitMarginPct: null,
    realizedProfitAvailable: false,
    marketPriceSensitivity,
    expenseReductionScenarios,
    pricePerKg: priceBases.length === 1 && valuationRows.every((row) => row.pricePerKg !== null)
      && valuationRows.every((row) => row.pricePerKg === valuationRows[0]?.pricePerKg)
      ? valuationRows[0]?.pricePerKg ?? null
      : null,
    priceBasis,
    missingExpenseAmountCount: costs.missingExpenseAmountCount,
    missingFeedCostCount: costs.missingFeedCostCount,
    missingVaccineCostCount: costs.missingVaccineCostCount,
    standingValueAvailable,
    totalRecordedCostsAvailable: costs.totalOperatingCostsAvailable,
    totalOperatingCostsAvailable: costs.totalOperatingCostsAvailable,
  };
};

const financialIndicatorsForSnapshot = (summary) => ({
  actualRevenue: summary.actualRevenue,
  recordedProfit: summary.recordedProfit,
  recordedCashFlow: summary.recordedCashFlow,
  recordedExpenses: summary.recordedExpenses,
  inventoryPurchaseExpenditure: summary.inventoryPurchaseExpenditure,
  feedPurchaseExpenditure: summary.feedPurchaseExpenditure,
  vaccineRestockingExpenditure: summary.vaccineRestockingExpenditure,
  inventoryPurchaseTransactionCount: summary.inventoryPurchaseTransactionCount,
  inventoryPurchaseTransactions: summary.inventoryPurchaseTransactions,
  missingInventoryPurchaseAmountCount: summary.missingInventoryPurchaseAmountCount,
  operationalRecordedExpenses: summary.operationalRecordedExpenses,
  pigAcquisitionCost: summary.pigAcquisitionCost ?? null,
  feedUsageCost: summary.feedUsageCost,
  vaccineUsageCost: summary.vaccineUsageCost,
  totalRecordedCosts: summary.totalRecordedCosts,
  standingWeightKg: summary.standingWeightKg,
  activePigCount: summary.activePigCount,
  soldPigCount: summary.soldPigCount,
  pricePerKg: summary.pricePerKg,
  standingValue: summary.standingValue,
  standingValueLessCosts: summary.standingValueLessCosts,
  standingValueMarginPct: summary.standingValueMarginPct,
  costToStandingValuePct: summary.costToStandingValuePct,
  standingValueToCostRatio: summary.standingValueToCostRatio,
  feedCostContributionPct: summary.feedCostContributionPct,
  vaccineCostContributionPct: summary.vaccineCostContributionPct,
  otherCostContributionPct: summary.otherCostContributionPct,
  expenseCategoryContributions: summary.expenseCategoryContributions,
  costPerActivePigPhp: summary.costPerActivePigPhp,
  costPerKgPhp: summary.costPerKgPhp,
  periodCostRecoveryPricePerKg: summary.periodCostRecoveryPricePerKg,
  realizedProfit: summary.realizedProfit,
  realizedProfitMarginPct: summary.realizedProfitMarginPct,
  realizedProfitAvailable: summary.realizedProfitAvailable,
  valuationChangePerPhpPerKg: summary.valuationChangePerPhpPerKg,
  marketPriceSensitivity: summary.marketPriceSensitivity,
  expenseReductionScenarios: summary.expenseReductionScenarios,
});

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
  inventory_purchase_expenditure: summary.inventoryPurchaseExpenditure,
  operational_recorded_expenses: summary.operationalRecordedExpenses,
  recorded_profit: summary.recordedProfit,
  feed_usage_cost: summary.feedUsageCost,
  vaccine_usage_cost: summary.vaccineUsageCost,
  total_recorded_costs: summary.totalRecordedCosts,
  total_operating_costs: summary.totalOperatingCosts,
  standing_weight_kg: summary.standingWeightKg,
  standing_value: summary.standingValue,
  standing_value_less_costs: summary.standingValueLessCosts,
  price_per_kg: summary.pricePerKg,
  price_basis: summary.priceBasis,
  missing_expense_amount_count: summary.missingExpenseAmountCount,
  missing_feed_cost_count: summary.missingFeedCostCount,
  missing_vaccine_cost_count: summary.missingVaccineCostCount,
  sales_available: summary.actualRevenue !== null,
  standing_value_available: summary.standingValueAvailable,
  total_recorded_costs_available: summary.totalRecordedCostsAvailable,
  total_operating_costs_available: summary.totalOperatingCostsAvailable,
  financial_indicators: financialIndicatorsForSnapshot(summary),
  updated_at: new Date().toISOString(),
});

const snapshotNumber = (value) => value === null || value === undefined ? null : Number(value);

export const financialSummaryFromSnapshot = (row) => {
  const indicators = row.financial_indicators && typeof row.financial_indicators === 'object'
    ? row.financial_indicators : {};
  return {
  actualRevenue: snapshotNumber(row.actual_revenue),
  recordedExpenses: snapshotNumber(row.recorded_expenses),
  inventoryPurchaseExpenditure: snapshotNumber(row.inventory_purchase_expenditure),
  feedPurchaseExpenditure: snapshotNumber(indicators.feedPurchaseExpenditure),
  vaccineRestockingExpenditure: snapshotNumber(indicators.vaccineRestockingExpenditure),
  inventoryPurchaseTransactionCount: Number(indicators.inventoryPurchaseTransactionCount || 0),
  inventoryPurchaseTransactions: Array.isArray(indicators.inventoryPurchaseTransactions) ? indicators.inventoryPurchaseTransactions : [],
  missingInventoryPurchaseAmountCount: Number(indicators.missingInventoryPurchaseAmountCount || 0),
  operationalRecordedExpenses: snapshotNumber(row.operational_recorded_expenses),
  recordedProfit: snapshotNumber(row.recorded_profit),
  feedUsageCost: snapshotNumber(row.feed_usage_cost),
  vaccineUsageCost: snapshotNumber(row.vaccine_usage_cost),
  totalRecordedCosts: snapshotNumber(row.total_recorded_costs),
  totalOperatingCosts: snapshotNumber(row.total_operating_costs),
  standingWeightKg: snapshotNumber(row.standing_weight_kg),
  standingValue: snapshotNumber(row.standing_value),
  standingValueLessCosts: snapshotNumber(row.standing_value_less_costs),
  pricePerKg: snapshotNumber(row.price_per_kg),
  priceBasis: row.price_basis || null,
  missingExpenseAmountCount: Number(row.missing_expense_amount_count || 0),
  missingFeedCostCount: Number(row.missing_feed_cost_count || 0),
  missingVaccineCostCount: Number(row.missing_vaccine_cost_count || 0),
  standingValueAvailable: Boolean(row.standing_value_available),
  totalRecordedCostsAvailable: Boolean(row.total_recorded_costs_available),
  totalOperatingCostsAvailable: Boolean(row.total_operating_costs_available),
  financialIndicators: indicators,
  storedAt: row.updated_at,
  };
};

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
