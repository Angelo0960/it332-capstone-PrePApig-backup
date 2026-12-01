import supabase from '../config/supabase.js';
import { getAiErrorHttpStatus } from '../services/aiGovernanceService.js';
import { buildExpenseAiSummary, generateExpenseAnalysis } from '../services/expenseAiService.js';

const MAX_EXPENSE_AI_RANGE_DAYS = 366;
const MAX_EXPENSE_AI_RECORDS = 5000;
const EXPENSE_QUERY_PAGE_SIZE = 500;

const isDate = (value) => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00.000Z`))
  && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
const isUuid = (value) => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const readOwnerRows = async ({ storage, table, fields, dateField, ownerId, from, to, batchId = null }) => {
  const makeQuery = () => {
    let query = storage.from(table)
      .select(fields)
      .eq('owner_id', ownerId)
      .order(dateField, { ascending: true });
    if (from) query = query.gte(dateField, from);
    if (to) query = query.lte(dateField, to);
    if (batchId) query = query.eq('batch_id', batchId);
    return query;
  };
  const records = [];
  for (let offset = 0; offset <= MAX_EXPENSE_AI_RECORDS; offset += EXPENSE_QUERY_PAGE_SIZE) {
    const pageSize = Math.min(EXPENSE_QUERY_PAGE_SIZE, MAX_EXPENSE_AI_RECORDS + 1 - offset);
    const { data, error } = await makeQuery().range(offset, offset + pageSize - 1);
    if (error) throw error;
    records.push(...(data || []));
    if (records.length > MAX_EXPENSE_AI_RECORDS || !data || data.length < pageSize) return records;
  }
  return records;
};

export const loadOwnerExpenseRecords = async ({ ownerId, from, to, batchId, storage = supabase }) => {
  const [expenses, purchases] = await Promise.all([
    readOwnerRows({ storage, table: 'expenses', fields: 'expense_type,amount,expense_date', dateField: 'expense_date', ownerId, from, to, batchId }),
    batchId
      ? Promise.resolve([])
      : readOwnerRows({ storage, table: 'inventory_purchases', fields: 'purchase_type,total_amount,purchase_date', dateField: 'purchase_date', ownerId, from, to }),
  ]);
  return [
    ...expenses.map((row) => ({ ...row, source: 'expenses' })),
    ...purchases.map((purchase) => ({
      expense_type: purchase.purchase_type === 'feed' ? 'Feed purchase' : 'Vaccine restocking',
      amount: purchase.total_amount,
      expense_date: purchase.purchase_date,
      source: 'inventory_purchases',
    })),
  ];
};

export const createExpenseAiAnalysisHandler = ({
  loadExpenses = loadOwnerExpenseRecords,
  generateAnalysis = generateExpenseAnalysis,
} = {}) => async (req, res) => {
  const ownerId = req.user?.id;
  if (!ownerId) return res.status(401).json({ success: false, message: 'Authentication is required' });

  const { from, to, batch_id: batchId } = req.body || {};
  if (!isDate(from) || !isDate(to) || from > to || (batchId !== undefined && !isUuid(batchId))) {
    return res.status(400).json({ success: false, message: 'A valid from/to date range and batch are required' });
  }
  const rangeDays = (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86400000 + 1;
  if (rangeDays > MAX_EXPENSE_AI_RANGE_DAYS) {
    return res.status(400).json({
      success: false,
      message: `Expense AI analysis is limited to ${MAX_EXPENSE_AI_RANGE_DAYS} days; narrow the date range.`,
    });
  }

  try {
    const records = await loadExpenses({ ownerId, from, to, batchId });
    if (records.length > MAX_EXPENSE_AI_RECORDS) {
      return res.status(413).json({
        success: false,
        message: `More than ${MAX_EXPENSE_AI_RECORDS} expense records match this range; narrow the date range.`,
        errorCategory: 'input_limit',
      });
    }
    const summary = buildExpenseAiSummary(records, { from, to, batchId });
    if (!summary.recordCount) {
      return res.status(200).json({
        success: true,
        available: false,
        message: 'No recorded expenses are available for this period and batch.',
        limitations: summary.limitations,
      });
    }

    const analysis = await generateAnalysis({
      summary,
      ownerId,
      cacheScope: `reports-expenses:${from || 'all'}:${to || 'all'}:${batchId || 'all'}`,
    });
    return res.status(200).json({ ...analysis, available: true });
  } catch (error) {
    const category = error.category || 'provider_error';
    const status = getAiErrorHttpStatus(category);
    console.error(JSON.stringify({
      event: 'expense_ai_analysis_failed',
      requestId: req.requestId || null,
      category,
      provider: error.provider || null,
      providerStatus: error.providerStatus || null,
      model: error.model || null,
    }));
    return res.status(status).json({
      success: false,
      message: error.category ? error.message : 'Expense AI analysis is temporarily unavailable.',
      errorCategory: category,
      requestId: req.requestId || null,
    });
  }
};

export default createExpenseAiAnalysisHandler();
