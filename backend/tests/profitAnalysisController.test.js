import assert from 'node:assert/strict';
import test from 'node:test';

const previousSupabaseEnvironment = {
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
};
process.env.SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY = `test.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.signature`;
process.env.SUPABASE_ANON_KEY = 'synthetic-test-anon-key';
const { createProfitAnalysisHandler } = await import('../controllers/profitAnalysisController.js');
for (const [key, value] of Object.entries(previousSupabaseEnvironment)) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const makeStorage = (rowsByTable) => ({
  from(table) {
    const query = {
      select: () => query,
      eq: () => query,
      gte: () => query,
      lte: () => query,
      order: () => query,
      in: () => query,
      range: async () => ({ data: rowsByTable[table] || [], error: null }),
    };
    return query;
  },
});

test('profit analysis uses the Financial Summary aggregation and passes its numerical indicators to AI', async () => {
  const storage = makeStorage({
    pig_batches: [{
      id: 'batch-1', batch_code: 'B-1', pig_count: 2, breed: 'cross', age_on_acquisition: 30,
      start_weight: 10, current_weight: 1310, sale_price_per_kg: '152.50',
      date_acquired: '2026-01-01', status: 'Active', weight_history: [],
    }],
    pigs: [
      { batch_id: 'batch-1', weight: '655', updated_at: '2026-11-30T00:00:00Z' },
      { batch_id: 'batch-1', weight: '655', updated_at: '2026-11-30T00:00:00Z' },
    ],
    harvest_sales: [{ batch_id: 'batch-1', sale_date: '2026-11-15', revenue: '2412479.81', pig_count: 10, total_weight_kg: '15000' }],
    expenses: [],
    feed_records: [{ quantity_kg: '1', unit_price_at_usage: '74019.68' }],
    vaccination_records: [{ dosage: '1', price_per_dose_at_usage: '396.36' }],
    inventory_purchases: [{ id: 'feed-purchase-1', purchase_type: 'feed', item_name: 'Tmpbc5', quantity: '50', unit: 'kg', unit_price: '82.80', total_amount: '4140.00', purchase_date: '2026-11-12', inventory_reference: 'private-stock-id', notes: 'private receipt note' }, { id: 'vaccine-purchase-1', purchase_type: 'vaccine', item_name: 'Vaccine A', quantity: '50', unit: 'dose', unit_price: '20.00', total_amount: '1000.00', purchase_date: '2026-11-13', inventory_reference: 'private-vaccine-stock-id', notes: 'another private note' }],
  });
  let aiContext;
  let aiCalls = 0;
  const handler = createProfitAnalysisHandler({
    storage,
    now: () => new Date('2026-11-30T00:00:00Z'),
    generateAnalysis: async (options) => {
      aiCalls += 1;
      aiContext = options.context;
      return { success: true, financialPerformance: { interpretation: 'test' } };
    },
  });
  let responseBody;
  const response = { json(body) { responseBody = body; return this; }, status() { return this; } };

  await handler({
    requestId: 'test-request',
    user: { id: 'owner-1' },
    body: { from: '2026-11-01', to: '2026-11-30', selected_price_per_kg: '152.50' },
  }, response);

  assert.equal(responseBody.success, true);
  assert.equal(aiCalls, 1);
  assert.equal(aiContext.financialIndicators.actualRevenue, 2412479.81);
  assert.equal(aiContext.financialIndicators.recordedExpenses, 5140);
  assert.equal(aiContext.financialIndicators.inventoryPurchaseExpenditure, 5140);
  assert.equal(aiContext.financialIndicators.feedPurchaseExpenditure, 4140);
  assert.equal(aiContext.financialIndicators.vaccineRestockingExpenditure, 1000);
  assert.equal(aiContext.financialIndicators.inventoryPurchaseTransactionCount, 2);
  assert.equal(aiContext.recordCounts.expenses, 2);
  assert.equal(aiContext.recordCounts.inventoryPurchases, 2);
  assert.equal(aiContext.financialSummary.recordedCostsInSelectedPeriod.recordedExpenseOutflowsPhp, 5140);
  assert.equal(aiContext.financialSummary.recordedCostsInSelectedPeriod.inventoryPurchaseExpenditurePhp, 5140);
  assert.equal(Object.hasOwn(aiContext.financialSummary, 'inventoryPurchaseTransactions'), false);
  assert.equal(JSON.stringify(aiContext).includes('private-stock-id'), false);
  assert.equal(JSON.stringify(aiContext).includes('private receipt note'), false);
  assert.equal(aiContext.financialIndicators.feedUsageCost, 74019.68);
  assert.equal(aiContext.financialIndicators.vaccineUsageCost, 396.36);
  assert.equal(aiContext.financialIndicators.totalRecordedCosts, 74416.04);
  assert.equal(aiContext.financialIndicators.standingValue, 199775);
  assert.equal(aiContext.financialIndicators.standingValueLessCosts, 125358.96);
  assert.equal(aiContext.financialIndicators.standingWeightKg, 1310);
  assert.equal(aiContext.financialIndicators.activePigCount, 2);
  assert.equal(aiContext.financialIndicators.soldPigCount, 10);
  assert.ok(Math.abs(aiContext.financialIndicators.standingValueMarginPct - 62.75) < 0.01);
  assert.ok(Math.abs(aiContext.financialIndicators.costToStandingValuePct - 37.25) < 0.01);
  assert.ok(Math.abs(aiContext.financialIndicators.feedCostContributionPct - 99.47) < 0.01);
  assert.ok(Math.abs(aiContext.financialIndicators.vaccineCostContributionPct - 0.53) < 0.01);
  assert.ok(Math.abs(aiContext.financialIndicators.standingValueToCostRatio - 2.68) < 0.01);
  assert.ok(Math.abs(aiContext.financialIndicators.periodCostRecoveryPricePerKg - 56.81) < 0.01);
  assert.equal(aiContext.financialIndicators.valuationChangePerPhpPerKg, 1310);
  assert.equal(aiContext.financialIndicators.realizedProfit, null);
  assert.equal(aiContext.financialIndicators.realizedProfitAvailable, false);
  assert.equal(aiContext.batchFilter.batchId, null);
});
