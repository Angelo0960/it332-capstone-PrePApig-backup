const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const isNumeric = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const isNonNegative = (value) => isNumeric(value) && Number(value) >= 0;

const normalizedType = (value) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export const classifyExpenseCategory = (value) => {
  const category = normalizedType(value);
  if (/\bfeed\b/.test(category)) return 'Feed';
  if (/\b(pig|piglet|swine)\b/.test(category) && /\b(purchase|acquisition|acquired|stocking)\b/.test(category)) return 'Pig acquisition';
  if (/\b(vaccine|vaccination|medicine|medication|veterinary|vet)\b/.test(category)) return 'Health and medicine';
  if (/\b(labor|labour|worker|salary)\b/.test(category)) return 'Labor';
  if (/\b(transport|fuel|delivery)\b/.test(category)) return 'Transport';
  if (/\b(electric|water|utilit(?:y|ies))\b/.test(category)) return 'Utilities';
  if (/\b(repair|maintenance)\b/.test(category)) return 'Repairs and maintenance';
  if (/\b(equipment|machinery)\b/.test(category)) return 'Equipment';
  return 'Other recorded expenses';
};

// Only the explicitly tracked Feed/Vaccine expense labels are treated as inventory purchases.
// This classification keeps purchase cash outflow separate from transaction-time consumption costs.
export const classifyInventoryPurchase = (value) => {
  const category = normalizedType(value);
  if (/^(feed|feeds|feed purchase|feed purchases|feed inventory|feed stock)$/.test(category)) return 'Feed';
  if (/^(vaccine|vaccines|vaccine purchase|vaccine purchases|vaccine inventory|vaccine stock|vaccination|vaccinations)$/.test(category)) return 'Vaccine';
  return null;
};

export class FinancialAggregationLimitError extends Error {
  constructor(table, limit) {
    super(`Financial aggregation exceeded the ${limit}-record limit for ${table}`);
    this.name = 'FinancialAggregationLimitError';
    this.category = 'input_limit';
    this.table = table;
    this.limit = limit;
  }
}

const loadTable = async ({ storage, table, fields, dateField, ownerId, from, to, batchId, pageSize, maxRecords }) => {
  const makeQuery = () => {
    let query = storage.from(table)
      .select(fields)
      .eq('owner_id', ownerId)
      .gte(dateField, from)
      .lte(dateField, to)
      .order(dateField, { ascending: true })
      .order('id', { ascending: true });
    if (batchId) query = query.eq('batch_id', batchId);
    return query;
  };

  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await makeQuery().range(offset, offset + pageSize - 1);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error(`Financial source ${table} returned an invalid record set`);
    rows.push(...data);
    if (rows.length > maxRecords) throw new FinancialAggregationLimitError(table, maxRecords);
    if (data.length < pageSize) return rows;
  }
};

export const loadFinancialCostRecords = async ({
  storage,
  ownerId,
  from,
  to,
  batchId = null,
  pageSize = 500,
  maxRecordsPerSource = Number.POSITIVE_INFINITY,
  expenseFields = 'id,batch_id,expense_type,amount,expense_date',
} = {}) => {
  if (!storage || typeof storage.from !== 'function') throw new TypeError('Financial aggregation storage is required');
  if (!ownerId) throw new TypeError('Financial aggregation owner is required');
  if (typeof from !== 'string' || typeof to !== 'string' || from > to) throw new TypeError('A valid financial date range is required');
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new TypeError('Financial aggregation page size must be a positive integer');

  const [expenses, feedRecords, vaccinationRecords] = await Promise.all([
    loadTable({ storage, table: 'expenses', fields: expenseFields, dateField: 'expense_date', ownerId, from, to, batchId, pageSize, maxRecords: maxRecordsPerSource }),
    loadTable({ storage, table: 'feed_records', fields: 'id,batch_id,quantity_kg,feeding_date,unit_price_at_usage', dateField: 'feeding_date', ownerId, from, to, batchId, pageSize, maxRecords: maxRecordsPerSource }),
    loadTable({ storage, table: 'vaccination_records', fields: 'id,batch_id,dosage,vaccination_date,price_per_dose_at_usage', dateField: 'vaccination_date', ownerId, from, to, batchId, pageSize, maxRecords: maxRecordsPerSource }),
  ]);
  return { expenses, feedRecords, vaccinationRecords };
};

export const aggregateFinancialCosts = ({ expenses = [], feedRecords = [], vaccinationRecords = [] } = {}) => {
  const expenseRows = Array.isArray(expenses) ? expenses : [];
  const feedRows = Array.isArray(feedRecords) ? feedRecords : [];
  const vaccineRows = Array.isArray(vaccinationRecords) ? vaccinationRecords : [];

  let recordedExpenseSum = 0;
  let inventoryPurchaseSum = 0;
  let operationalExpenseSum = 0;
  let pigAcquisitionSum = 0;
  let missingExpenseAmountCount = 0;
  const operationalBreakdown = new Map();
  const purchaseBreakdown = new Map();

  for (const row of expenseRows) {
    if (!isNonNegative(row?.amount)) {
      missingExpenseAmountCount += 1;
      continue;
    }
    const amount = Number(row.amount);
    recordedExpenseSum += amount;
    const purchaseType = classifyInventoryPurchase(row.expense_type);
    if (purchaseType) {
      inventoryPurchaseSum += amount;
      purchaseBreakdown.set(purchaseType, (purchaseBreakdown.get(purchaseType) || 0) + amount);
    } else {
      operationalExpenseSum += amount;
      const category = classifyExpenseCategory(row.expense_type);
      if (category === 'Pig acquisition') pigAcquisitionSum += amount;
      operationalBreakdown.set(category, (operationalBreakdown.get(category) || 0) + amount);
    }
  }

  const missingFeedCostCount = feedRows.filter((row) => !isNonNegative(row?.quantity_kg) || !isNonNegative(row?.unit_price_at_usage)).length;
  const feedUsageCost = missingFeedCostCount
    ? null
    : roundMoney(feedRows.reduce((sum, row) => sum + Number(row.quantity_kg) * Number(row.unit_price_at_usage), 0));

  const missingVaccineCostCount = vaccineRows.filter((row) => {
    const dosage = Number(row?.dosage);
    return !isNumeric(row?.dosage) || !Number.isSafeInteger(dosage) || dosage <= 0
      || !isNonNegative(row?.price_per_dose_at_usage);
  }).length;
  const vaccineUsageCost = missingVaccineCostCount
    ? null
    : roundMoney(vaccineRows.reduce((sum, row) => sum + Number(row.dosage) * Number(row.price_per_dose_at_usage), 0));

  const allExpenseAmountsAvailable = missingExpenseAmountCount === 0;
  const recordedExpenses = allExpenseAmountsAvailable ? roundMoney(recordedExpenseSum) : null;
  const inventoryPurchaseExpenditure = allExpenseAmountsAvailable ? roundMoney(inventoryPurchaseSum) : null;
  const operationalRecordedExpenses = allExpenseAmountsAvailable ? roundMoney(operationalExpenseSum) : null;
  const totalOperatingCosts = allExpenseAmountsAvailable && feedUsageCost !== null && vaccineUsageCost !== null
    ? roundMoney(operationalExpenseSum + feedUsageCost + vaccineUsageCost)
    : null;

  return {
    recordedExpenses,
    inventoryPurchaseExpenditure,
    operationalRecordedExpenses,
    pigAcquisitionCost: allExpenseAmountsAvailable ? roundMoney(pigAcquisitionSum) : null,
    feedUsageCost,
    vaccineUsageCost,
    totalOperatingCosts,
    totalOperatingCostsAvailable: totalOperatingCosts !== null,
    missingExpenseAmountCount,
    missingFeedCostCount,
    missingVaccineCostCount,
    recordedExpenseCount: expenseRows.length,
    feedRecordCount: feedRows.length,
    vaccinationRecordCount: vaccineRows.length,
    totalSourceRecordCount: expenseRows.length + feedRows.length + vaccineRows.length,
    operationalExpenseBreakdown: [...operationalBreakdown.entries()]
      .map(([category, amount]) => ({ category, amountPhp: roundMoney(amount) }))
      .sort((left, right) => right.amountPhp - left.amountPhp || left.category.localeCompare(right.category)),
    inventoryPurchaseBreakdown: [...purchaseBreakdown.entries()]
      .map(([category, amount]) => ({ category, amountPhp: roundMoney(amount) }))
      .sort((left, right) => left.category.localeCompare(right.category)),
  };
};
