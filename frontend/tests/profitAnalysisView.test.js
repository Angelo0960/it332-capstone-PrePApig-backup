import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const reportsSource = readFileSync(new URL('../src/pages/AnalyticsReportScreen.jsx', import.meta.url), 'utf8');

test('Reports renders the module-specific financial interpretation view', () => {
  assert.match(reportsSource, /ProfitAnalysisView/);
  assert.match(reportsSource, /profit-ai-analysis-v5:/);
  const viewSource = readFileSync(new URL('../src/components/ProfitAnalysisView.jsx', import.meta.url), 'utf8');
  for (const section of ['Financial Performance', 'Cost Efficiency', 'Profitability', 'Market Price Sensitivity', 'Financial Risk', 'Recommendations', 'Data Limitations']) {
    assert.ok(viewSource.includes(section), `missing section: ${section}`);
  }
  assert.match(viewSource, /standingValueMarginPct/);
  assert.match(viewSource, /periodCostRecoveryPricePerKg/);
  assert.match(viewSource, /marketPriceSensitivity\?\.scenarios/);
});

test('structured profit analysis renders backend metrics and sections as responsive markup', async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
  try {
    const { default: ProfitAnalysisView } = await server.ssrLoadModule('/src/components/ProfitAnalysisView.jsx');
    const formatCurrency = (value) => `PHP ${Number(value).toFixed(2)}`;
    const formatPricePerKg = (value) => `PHP ${Number(value).toFixed(2)}/kg`;
    const markup = renderToStaticMarkup(createElement(ProfitAnalysisView, {
      deterministic: { financialIndicators: {
        standingValueMarginPct: 62.75,
        costToStandingValuePct: 37.25,
        standingValueToCostRatio: 2.68,
        feedCostContributionPct: 99.47,
        vaccineCostContributionPct: 0.53,
        periodCostRecoveryPricePerKg: 56.81,
        marketPriceSensitivity: { scenarios: [{ priceChangePct: 5, estimatedValue: 209763.75, valueChangePhp: 9988.75 }] },
        expenseReductionScenarios: [{ reductionPct: 5, savingsPhp: 3720.80, remainingCostsPhp: 70695.24 }],
      } },
      analysis: {
        financialPerformance: { interpretation: 'Sales are realized; livestock valuation remains estimated.', metricReferences: ['standingValueMarginPct'] },
        costEfficiency: { interpretation: 'Feed dominates recorded costs.', metricReferences: ['feedCostContributionPct'] },
        profitability: { interpretation: 'Standing-value margin is not realized profit.', metricReferences: ['standingValueMarginPct'] },
        marketPriceSensitivity: { interpretation: 'A price change shifts the estimated valuation.', metricReferences: ['marketPriceSensitivity'] },
        riskLevel: 'low',
        riskReasons: [{ reason: 'No supported high risk signal.', metricReferences: ['totalRecordedCosts'] }],
        suggestion: 'Review feed purchasing efficiency.',
        actions: [{ action: 'Compare feed supplier quotes.', metricReferences: ['feedUsageCost'] }],
        limitations: ['Lifecycle costs are incomplete.'],
      },
      formatCurrency,
      formatPricePerKg,
    }));
    for (const section of ['Financial Performance', 'Cost Efficiency', 'Profitability', 'Market Price Sensitivity', 'Financial Risk', 'Recommendations', 'Data Limitations']) {
      assert.ok(markup.includes(section), `missing rendered section: ${section}`);
    }
    assert.match(markup, /62\.75%/);
    assert.match(markup, /2\.68×/);
    assert.match(markup, /PHP 56\.81\/kg/);
    assert.match(markup, /9,?988\.75/);
    assert.match(markup, /grid-cols-2/);
  } finally {
    await server.close();
  }
});
