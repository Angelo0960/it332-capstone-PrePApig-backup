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

const loadTable = async ({ storage, table, fields, dateField, ownerId, from, to, batchId, batchScoped = true, pageSize, maxRecords }) => {
  const makeQuery = () => {
    let query = storage.from(table)
      .select(fields)
      .eq('owner_id', ownerId)
      .gte(dateField, from)
      .lte(dateField, to)
      .order(dateField, { ascending: true })
      .order('id', { ascending: true });
    if (batchScoped && batchId) query = query.eq('batch_id', batchId);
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

  const inventoryPurchasesPromise = batchId
    ? Promise.resolve([])
    : loadTable({
      storage,
      table: 'inventory_purchases',
      fields: 'id,purchase_type,item_name,quantity,unit,unit_price,total_amount,purchase_date,expiry_date,inventory_reference,notes,created_at',
      dateField: 'purchase_date',
      ownerId,
      from,
      to,
      batchScoped: false,
      pageSize,
      maxRecords: maxRecordsPerSource,
    });
  const [expenses, feedRecords, vaccinationRecords, inventoryPurchases] = await Promise.all([
    loadTable({ storage, table: 'expenses', fields: expenseFields, dateField: 'expense_date', ownerId, from, to, batchId, pageSize, maxRecords: maxRecordsPerSource }),
    loadTable({ storage, table: 'feed_records', fields: 'id,batch_id,quantity_kg,feeding_date,unit_price_at_usage', dateField: 'feeding_date', ownerId, from, to, batchId, pageSize, maxRecords: maxRecordsPerSource }),
    loadTable({ storage, table: 'vaccination_records', fields: 'id,batch_id,dosage,vaccination_date,price_per_dose_at_usage', dateField: 'vaccination_date', ownerId, from, to, batchId, pageSize, maxRecords: maxRecordsPerSource }),
    inventoryPurchasesPromise,
  ]);
  return { expenses, feedRecords, vaccinationRecords, inventoryPurchases };
};

export const aggregateFinancialCosts = ({ expenses = [], feedRecords = [], vaccinationRecords = [], inventoryPurchases = [] } = {}) => {
  const expenseRows = Array.isArray(expenses) ? expenses : [];
  const feedRows = Array.isArray(feedRecords) ? feedRecords : [];
  const vaccineRows = Array.isArray(vaccinationRecords) ? vaccinationRecords : [];
  const purchaseRows = Array.isArray(inventoryPurchases) ? inventoryPurchases : [];

  let recordedExpenseSum = 0;
  let inventoryPurchaseSum = 0;
  let operationalExpenseSum = 0;
  let pigAcquisitionSum = 0;
  let missingExpenseAmountCount = 0;
  const operationalBreakdown = new Map();
  const purchaseBreakdown = new Map();
  const legacyPurchaseTransactions = [];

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
      legacyPurchaseTransactions.push({
        id: String(row.id || ''),
        itemName: row.description || row.expense_type || 'Inventory purchase',
        purchaseType: purchaseType.toLowerCase(),
        purchaseDate: row.expense_date || null,
        quantity: null,
        unit: null,
        unitPrice: null,
        totalAmount: amount,
        notes: row.description || null,
        source: 'expenses',
      });
    } else {
      operationalExpenseSum += amount;
      const category = classifyExpenseCategory(row.expense_type);
      if (category === 'Pig acquisition') pigAcquisitionSum += amount;
      operationalBreakdown.set(category, (operationalBreakdown.get(category) || 0) + amount);
    }
  }

  let durablePurchaseSum = 0;
  let missingInventoryPurchaseAmountCount = 0;
  const durablePurchaseTransactions = [];
  for (const row of purchaseRows) {
    if (!isNonNegative(row?.total_amount)) {
      missingInventoryPurchaseAmountCount += 1;
      continue;
    }
    const amount = Number(row.total_amount);
    const purchaseType = String(row.purchase_type || '').trim().toLowerCase();
    durablePurchaseSum += amount;
    const category = purchaseType === 'feed' ? 'Feed' : 'Vaccine';
    purchaseBreakdown.set(category, (purchaseBreakdown.get(category) || 0) + amount);
    durablePurchaseTransactions.push({
      id: String(row.id),
      itemName: row.item_name,
      purchaseType,
      purchaseDate: row.purchase_date,
      quantity: Number(row.quantity),
      unit: row.unit,
      unitPrice: Number(row.unit_price),
      totalAmount: amount,
      expiryDate: row.expiry_date || null,
      inventoryReference: row.inventory_reference || null,
      notes: row.notes || null,
      source: 'inventory_purchases',
    });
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
  const allPurchaseAmountsAvailable = missingInventoryPurchaseAmountCount === 0;
  const recordedExpenses = allExpenseAmountsAvailable && allPurchaseAmountsAvailable
    ? roundMoney(recordedExpenseSum + durablePurchaseSum) : null;
  const inventoryPurchaseExpenditure = allExpenseAmountsAvailable && allPurchaseAmountsAvailable
    ? roundMoney(inventoryPurchaseSum + durablePurchaseSum) : null;
  const operationalRecordedExpenses = allExpenseAmountsAvailable ? roundMoney(operationalExpenseSum) : null;
  const totalOperatingCosts = allExpenseAmountsAvailable && feedUsageCost !== null && vaccineUsageCost !== null
    ? roundMoney(operationalExpenseSum + feedUsageCost + vaccineUsageCost)
    : null;

  return {
    recordedExpenses,
    inventoryPurchaseExpenditure,
    feedPurchaseExpenditure: allExpenseAmountsAvailable && allPurchaseAmountsAvailable
      ? roundMoney(purchaseBreakdown.get('Feed') || 0) : null,
    vaccineRestockingExpenditure: allExpenseAmountsAvailable && allPurchaseAmountsAvailable
      ? roundMoney(purchaseBreakdown.get('Vaccine') || 0) : null,
    inventoryPurchaseTransactionCount: legacyPurchaseTransactions.length + purchaseRows.length,
    inventoryPurchaseTransactions: [...legacyPurchaseTransactions, ...durablePurchaseTransactions]
      .sort((left, right) => String(left.purchaseDate || '').localeCompare(String(right.purchaseDate || '')) || left.id.localeCompare(right.id)),
    missingInventoryPurchaseAmountCount,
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
    totalSourceRecordCount: expenseRows.length + feedRows.length + vaccineRows.length + purchaseRows.length,
    operationalExpenseBreakdown: [...operationalBreakdown.entries()]
      .map(([category, amount]) => ({ category, amountPhp: roundMoney(amount) }))
      .sort((left, right) => right.amountPhp - left.amountPhp || left.category.localeCompare(right.category)),
    inventoryPurchaseBreakdown: [...purchaseBreakdown.entries()]
      .map(([category, amount]) => ({ category, amountPhp: roundMoney(amount) }))
      .sort((left, right) => left.category.localeCompare(right.category)),
  };
};
