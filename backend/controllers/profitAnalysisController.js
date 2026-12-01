import supabase from '../config/supabase.js';
import { collectPages } from '../services/pagination.js';
import { loadFinancialCostRecords } from '../services/financialAggregationService.js';
import { calculateFinancialSummary } from '../services/financialSummaryService.js';
import { validDate } from './salesController.js';
import { generateProfitAnalysis } from '../services/profitAiService.js';
import { logProfitAiDiagnostic, runProfitAiStage } from '../services/profitAnalysisDiagnostics.js';

const round = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const numeric = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dateAgeDays = (date, today = new Date()) => {
  if (!date || !validDate(String(date).slice(0, 10))) return null;
  return Math.max(0, Math.floor((Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - Date.parse(`${String(date).slice(0, 10)}T00:00:00Z`)) / 86400000));
};

const summarizeGrowth = (batch, pigs, now = new Date()) => {
  const rows = pigs.filter((pig) => String(pig.batch_id) === String(batch.id));
  const expectedCount = Number(batch.pig_count);
  const validWeights = rows.every((pig) => numeric(pig.weight) && Number(pig.weight) >= 0);
  const complete = Number.isSafeInteger(expectedCount) && expectedCount > 0 && rows.length === expectedCount && validWeights;
  const totalWeightKg = complete ? round(rows.reduce((sum, pig) => sum + Number(pig.weight), 0)) : null;
  const currentWeightDates = [...new Set(rows.map((pig) => {
    const timestamp = Date.parse(pig.updated_at || '');
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : null;
  }).filter(Boolean))];
  const hasCurrentTimestamps = rows.every((pig) => Number.isFinite(Date.parse(pig.updated_at || '')));
  const currentSnapshotDate = complete && hasCurrentTimestamps && currentWeightDates.length === 1 ? currentWeightDates[0] : null;
  const currentAverageWeightKg = complete ? round(totalWeightKg / rows.length) : null;
  const history = (Array.isArray(batch.weight_history) ? batch.weight_history : [])
    .map((point) => ({ date: String(point?.date || '').slice(0, 10), weightKg: Number(point?.weight), source: String(point?.source || 'recorded') }))
    .filter((point) => validDate(point.date) && Number.isFinite(point.weightKg) && point.weightKg >= 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const latestDatedPoint = currentSnapshotDate ? [...history].reverse().find((point) => point.date < currentSnapshotDate) : null;
  const hasStartWeight = numeric(batch.start_weight) && Number(batch.start_weight) >= 0 && validDate(String(batch.date_acquired || '').slice(0, 10));
  const previous = latestDatedPoint || (hasStartWeight ? {
    date: String(batch.date_acquired).slice(0, 10),
    weightKg: Number(batch.start_weight),
    source: 'recorded batch start weight',
  } : null);
  let growth = null;
  if (complete && currentSnapshotDate && previous && previous.date < currentSnapshotDate && currentAverageWeightKg >= previous.weightKg) {
    const elapsedDays = Math.max(1, Math.floor((Date.parse(`${currentSnapshotDate}T00:00:00Z`) - Date.parse(`${previous.date}T00:00:00Z`)) / 86400000));
    growth = {
      previousSnapshotDate: previous.date,
      currentSnapshotDate,
      previousAverageWeightKg: round(previous.weightKg),
      currentAverageWeightKg,
      gainKg: round(currentAverageWeightKg - previous.weightKg),
      gainKgPerDay: round((currentAverageWeightKg - previous.weightKg) / elapsedDays),
      previousSnapshotSource: previous.source,
      currentWeightSource: 'sum of owner-scoped individual pig records',
    };
  }
  const acquiredAge = Number(batch.age_on_acquisition);
  const daysSinceAcquisition = dateAgeDays(batch.date_acquired, now);
  const ageDays = Number.isFinite(acquiredAge) && acquiredAge >= 0 && daysSinceAcquisition !== null ? Math.floor(acquiredAge) + daysSinceAcquisition : null;
  return {
    batchCode: batch.batch_code || 'Unnamed batch',
    status: batch.status || 'unknown',
    pigCount: complete ? rows.length : null,
    expectedPigCount: Number.isSafeInteger(expectedCount) ? expectedCount : null,
    totalWeightKg,
    currentAverageWeightKg,
    ageDays,
    growth,
    validWeightHistorySnapshots: history.length,
    weightHistorySources: [...new Set(history.map((point) => point.source))],
    weightDataComplete: complete,
  };
};

export const createProfitAnalysisHandler = ({ storage = supabase, generateAnalysis = generateProfitAnalysis, now = () => new Date() } = {}) => {
const generateAiProfitAnalysis = async (req, res) => {
  const requestStartedAt = Date.now();
  let currentStage = 'validate_request';
  logProfitAiDiagnostic({
    event: 'profit_ai_request_started',
    level: 'info',
    requestId: req.requestId,
    stage: currentStage,
    durationMs: 0,
  });
  try {
    const { from, to, batch_id: batchId, selected_price_per_kg: selectedPriceRaw, reference_price_per_kg: referencePriceRaw, price_source: priceSource } = req.body || {};
    if (!validDate(from) || !validDate(to) || from > to || batchId && !uuid.test(batchId)) {
      return res.status(400).json({ success: false, message: 'Valid date range and batch ID are required' });
    }
    if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 366 * 86400000) {
      return res.status(400).json({ success: false, message: 'The analysis date range cannot exceed 366 days' });
    }
    const parsePrice = (value) => value === null || value === undefined || value === '' ? null : Number(value);
    const selectedPrice = parsePrice(selectedPriceRaw);
    const referencePrice = parsePrice(referencePriceRaw);
    if ([selectedPrice, referencePrice].some((price) => price !== null && (!Number.isFinite(price) || price <= 0 || price > 100000))) {
      return res.status(400).json({ success: false, message: 'Price assumptions must be positive values no greater than 100000 per kg' });
    }

    const batchQuery = (includeWeightHistory = true) => {
      const fields = 'id,batch_code,pig_count,breed,age_on_acquisition,start_weight,current_weight,sale_price_per_kg,date_acquired,status'
        + (includeWeightHistory ? ',weight_history' : '');
      let query = storage.from('pig_batches')
        .select(fields)
        .eq('owner_id', req.user.id)
        .order('id');
      if (batchId) query = query.eq('id', batchId);
      return query;
    };
    const salesQuery = () => {
      let query = storage.from('harvest_sales')
        .select('id,batch_id,sale_date,revenue,pig_count,total_weight_kg')
        .eq('owner_id', req.user.id)
        .gte('sale_date', from)
        .lte('sale_date', to)
        .order('sale_date').order('id');
      if (batchId) query = query.eq('batch_id', batchId);
      return query;
    };
    const pigQuery = (activeBatchIds) => {
      let query = storage.from('pigs').select('batch_id,weight,updated_at').eq('owner_id', req.user.id).order('id');
      if (activeBatchIds.length) query = query.in('batch_id', activeBatchIds);
      return query;
    };
    let weightHistoryAvailable = true;
    let batches;
    try {
      currentStage = 'load_batches_with_weight_history';
      batches = await runProfitAiStage({
        requestId: req.requestId,
        stage: currentStage,
        run: () => collectPages(() => batchQuery(true)),
      });
    } catch (error) {
      if (error.code !== '42703' && error.code !== 'PGRST204') throw error;
      weightHistoryAvailable = false;
      currentStage = 'load_batches_without_weight_history';
      batches = await runProfitAiStage({
        requestId: req.requestId,
        stage: currentStage,
        run: () => collectPages(() => batchQuery(false)),
      });
    }
    const activeBatches = batches.filter((batch) => String(batch.status || '').trim().toLowerCase() === 'active');
    const activeBatchIds = activeBatches.map((batch) => batch.id);
    const [pigs, salesResult, costRecords] = await Promise.all([
      runProfitAiStage({ requestId: req.requestId, stage: 'load_pigs', run: () => activeBatchIds.length ? collectPages(() => pigQuery(activeBatchIds)) : [] }),
      Promise.resolve().then(() => collectPages(salesQuery)).then((data) => ({ data, error: null }), (error) => ({ data: [], error })),
      runProfitAiStage({
        requestId: req.requestId,
        stage: 'load_financial_cost_records',
        run: () => loadFinancialCostRecords({
          storage,
          ownerId: req.user.id,
          from,
          to,
          batchId: batchId || null,
          expenseFields: 'id,batch_id,expense_type,amount,expense_date,description',
        }),
      }),
    ]);
    const salesAvailable = salesResult.error === null;
    const sales = salesResult.data;
    const { expenses, feedRecords: feeds, vaccinationRecords: vaccinations, inventoryPurchases } = costRecords;
    currentStage = 'build_deterministic_analysis';
    if (!batches.length) {
      return res.status(200).json({ success: true, available: false, message: 'No pig-batch records are available for this selection.', limitations: ['No pig batch is available for standing-value analysis.'] });
    }

    const requestDate = now();
    const growth = activeBatches.map((batch) => summarizeGrowth(batch, pigs, requestDate));
    const costsAttributableToActivePigs = activeBatches.length > 0
      && activeBatches.length === batches.length;
    const summary = calculateFinancialSummary({
      sales,
      salesAvailable,
      expenses,
      inventoryPurchases,
      feedRecords: feeds,
      vaccinationRecords: vaccinations,
      batches,
      pigs,
      selectedPricePerKg: selectedPrice,
      referencePricePerKg: referencePrice,
      priceSource: selectedPrice !== null ? String(priceSource || 'user-selected local price').slice(0, 100) : null,
      costsAttributableToActivePigs,
    });
    const financialIndicators = {
      actualRevenue: summary.actualRevenue,
      recordedExpenses: summary.recordedExpenses,
      inventoryPurchaseExpenditure: summary.inventoryPurchaseExpenditure,
      feedPurchaseExpenditure: summary.feedPurchaseExpenditure,
      vaccineRestockingExpenditure: summary.vaccineRestockingExpenditure,
      inventoryPurchaseTransactionCount: summary.inventoryPurchaseTransactionCount,
      missingInventoryPurchaseAmountCount: summary.missingInventoryPurchaseAmountCount,
      operationalRecordedExpenses: summary.operationalRecordedExpenses,
      pigAcquisitionCost: summary.pigAcquisitionCost,
      feedUsageCost: summary.feedUsageCost,
      vaccineUsageCost: summary.vaccineUsageCost,
      totalRecordedCosts: summary.totalRecordedCosts,
      recordedProfit: summary.recordedProfit,
      recordedCashFlow: summary.recordedCashFlow,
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
      historicalComparison: null,
    };
    const limitations = [];
    if (!salesAvailable) limitations.push('Recorded sales could not be loaded for this report period.');
    if (!weightHistoryAvailable) limitations.push('Stored weight-history snapshots are unavailable; current standing weight uses complete current pig records only.');
    if (growth.some((row) => !row.weightDataComplete)) limitations.push('At least one active batch lacks a complete current individual-pig weight total, so its standing value is unavailable.');
    if (growth.some((row) => !row.growth)) limitations.push('Some batches lack two dated weight points for a recent growth calculation.');
    if (growth.some((row) => row.ageDays === null)) limitations.push('Some batches lack acquisition-date or age-at-acquisition data.');
    if (growth.some((row) => row.growth?.previousSnapshotSource === 'auto_feed')) limitations.push('Some growth comparisons start from a feed-based calculated weight, not a direct physical weigh-in.');
    if (summary.missingExpenseAmountCount) limitations.push(`${summary.missingExpenseAmountCount} expense row(s) lack a valid amount; expense totals are unavailable.`);
    if (summary.missingFeedCostCount) limitations.push(`${summary.missingFeedCostCount} feed-use row(s) lack a valid transaction-time quantity or price.`);
    if (summary.missingVaccineCostCount) limitations.push(`${summary.missingVaccineCostCount} vaccination row(s) lack a valid dose or transaction-time price.`);
    if (!summary.standingValueAvailable) limitations.push('Standing livestock value is unavailable because a complete weight total or valid market-price basis is unavailable.');
    if (!costsAttributableToActivePigs) limitations.push('All-batch costs may include inactive batches; per-active-pig and per-kilogram cost attribution is therefore not reported.');
    if (batchId) limitations.push('Only expenses explicitly assigned to the selected batch are included; unassigned expenses are not allocated.');
    if (!summary.realizedProfitAvailable) limitations.push('The records do not provide complete lifecycle costs allocated to pigs sold; realized profit and realized margin are not asserted.');
    limitations.push('Period-cost recovery price uses only recorded costs in the selected date range; it is not a full lifecycle break-even price.');
    limitations.push('No comparable prior-period financial snapshot is available for this analysis.');
    const weightMeasurementProvenance = growth.map((row) => ({
      batchCode: row.batchCode,
      complete: row.weightDataComplete,
      currentWeightBasis: 'sum of current owner-scoped pigs.weight values; per-entry measurement source is not stored in this query',
      recordedHistorySources: row.weightHistorySources,
    }));
    const context = {
      period: { from, to },
      selection: batchId ? 'selected batch' : 'all active batches for valuation; farm-wide period costs and sales',
      batchFilter: { batchId: batchId || null, scope: batchId ? 'selected batch only' : 'all batches for ledger/costs; active batches for standing value' },
      financialIndicators,
      financialSummary: {
        recordedCostsInSelectedPeriod: {
          recordedExpenseOutflowsPhp: summary.recordedExpenses,
          inventoryPurchaseExpenditurePhp: summary.inventoryPurchaseExpenditure,
          operationalRecordedExpensesPhp: summary.operationalRecordedExpenses,
          feedUsageCostPhp: summary.feedUsageCost,
          vaccineUsageCostPhp: summary.vaccineUsageCost,
          feedPurchaseExpenditurePhp: summary.feedPurchaseExpenditure,
          vaccineRestockingExpenditurePhp: summary.vaccineRestockingExpenditure,
          inventoryPurchaseTransactionCount: summary.inventoryPurchaseTransactionCount,
        },
        totalRecordedCostsPhp: summary.totalRecordedCosts,
        estimatedStandingValuePhp: summary.standingValue,
        estimatedStandingValueLessSelectedPeriodCostsPhp: summary.standingValueLessCosts,
      },
      priceBasis: summary.priceBasis,
      growth,
      weightMeasurementProvenance,
      recordCounts: {
        sales: salesAvailable ? sales.length : null,
        expenses: expenses.length + inventoryPurchases.length,
        inventoryPurchases: inventoryPurchases.length,
        feedUsage: feeds.length,
        vaccinations: vaccinations.length,
      },
      missingFinancialInformation: limitations,
      limitations,
      priceSource: selectedPrice !== null ? String(priceSource || 'user-selected local price').slice(0, 100) : null,
    };
    if (req.aiSignal?.aborted || res.headersSent) return;
    let aiAnalysis = null;
    let aiAnalysisError = null;
    let aiAnalysisErrorCategory = null;
    try {
      currentStage = 'generate_ai_interpretation';
      aiAnalysis = await generateAnalysis({
        context,
        ownerId: req.user.id,
        cacheScope: `${from}:${to}:${batchId || 'active'}`,
        signal: req.aiSignal,
      });
      aiAnalysisError = aiAnalysis?.cacheMetadata?.error?.message || null;
      aiAnalysisErrorCategory = aiAnalysis?.cacheMetadata?.error?.category || null;
    } catch (aiError) {
      if (req.aiSignal?.aborted || res.headersSent) return;
      logProfitAiDiagnostic({
        event: 'profit_ai_analysis_failed',
        requestId: req.requestId,
        stage: currentStage,
        durationMs: Date.now() - requestStartedAt,
        error: aiError,
        category: aiError.category || 'provider_error',
      });
      aiAnalysisErrorCategory = aiError.category || null;
      aiAnalysisError = String(aiError.message || '').includes('not configured')
        ? 'AI profit analysis is not configured.'
        : aiError.category ? aiError.message : 'AI interpretation is temporarily unavailable.';
    }
    if (req.aiSignal?.aborted || res.headersSent) return;
    res.json({ success: true, available: true, deterministic: context, aiAnalysis, aiAnalysisError, aiAnalysisErrorCategory });
  } catch (error) {
    if (req.aiSignal?.aborted || res.headersSent) return;
    logProfitAiDiagnostic({
      event: 'profit_ai_request_failed',
      requestId: req.requestId,
      stage: currentStage,
      durationMs: Date.now() - requestStartedAt,
      error,
    });
    const missingKey = String(error.message || '').includes('not configured');
    const missingMigration = error.code === '42703' || error.code === 'PGRST204';
    res.status(missingKey ? 503 : missingMigration ? 503 : 502).json({
      success: false,
      message: missingKey ? 'AI profit analysis is not configured' : missingMigration ? 'Required growth or expense fields are unavailable; verify the database schema migrations' : 'AI profit analysis is temporarily unavailable',
    });
  }
};
return generateAiProfitAnalysis;
};

export const generateAiProfitAnalysis = createProfitAnalysisHandler();
