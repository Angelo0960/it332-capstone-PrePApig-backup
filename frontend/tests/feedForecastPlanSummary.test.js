import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import FeedForecastPlanSummary from '../src/components/FeedForecastPlanSummary.js';

const formatCurrency = (value) => `PHP ${Number(value).toFixed(2)}`;

const props = {
  metrics: {
    date: '2026-12-01',
    totalForecastKg: 383.757,
    bagEquivalent: 7.67514,
    wholeBagsForTotalNeed: 8,
    estimatedCostPhp: 9389.52,
    rationForecasts: [
      { feedStage: 'Super Bilk', rationCode: 'Tmpbc5', forecastKg: 0.569, estimatedCostPhp: 20.74 },
      { feedStage: 'Grower', rationCode: 'HG-Premium', forecastKg: 201.959, estimatedCostPhp: 6312.62 },
      { feedStage: 'Starter', rationCode: 'HS-Premium', forecastKg: 92.291, estimatedCostPhp: 3018.48 },
      { feedStage: 'Finisher', rationCode: 'HPSPM', forecastKg: 88.938, estimatedCostPhp: 3037.68 },
    ],
  },
  stockSnapshot: {
    totalRecordedStockKg: 1060.54,
    rationForecasts: [
      { rationCode: 'Tmpbc5', stockQuantityKg: 481.12 },
      { rationCode: 'HG-Premium', stockQuantityKg: 217.09 },
      { rationCode: 'HS-Premium', stockQuantityKg: 375.24 },
      { rationCode: 'HPSPM', stockQuantityKg: 33.29 },
    ],
  },
  formatCurrency,
};

test('renders the overall feed plan but hides per-ration need, stock, and cost details', () => {
  const markup = renderToStaticMarkup(createElement(FeedForecastPlanSummary, props));

  assert.match(markup, /Backend-calculated feed plan/);
  assert.match(markup, /Total projected need:/);
  assert.match(markup, /Estimated consumption cost:/);
  assert.match(markup, /Recorded feed stock:/);
  assert.match(markup, /1060\.54 kg total/);
  for (const detail of ['Super Bilk', 'Grower', 'Starter', 'Finisher', '481.12 kg', '217.09 kg', '375.24 kg', '33.29 kg', 'PHP 20.74']) {
    assert.equal(markup.includes(detail), false, `The UI should hide ${detail}`);
  }
});

test('preserves incomplete-forecast and missing-price warnings', () => {
  const markup = renderToStaticMarkup(createElement(FeedForecastPlanSummary, {
    ...props,
    metrics: { ...props.metrics, reconciliationStatus: 'partial', costStatus: 'unavailable_missing_ration_price' },
  }));

  assert.match(markup, /This total is partial/);
  assert.match(markup, /Cost is unavailable/);
});

test('renders nothing before forecast metrics are available', () => {
  const markup = renderToStaticMarkup(createElement(FeedForecastPlanSummary, {
    metrics: null,
    stockSnapshot: null,
    formatCurrency,
  }));

  assert.equal(markup, '');
});
