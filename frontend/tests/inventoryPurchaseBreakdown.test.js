import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import InventoryPurchaseBreakdown from '../src/components/InventoryPurchaseBreakdown.js';

const formatCurrency = (value) => `PHP ${Number(value).toFixed(2)}`;

test('renders collapsed transaction provenance and reconciled purchase subtotals', () => {
  const markup = renderToStaticMarkup(createElement(InventoryPurchaseBreakdown, {
    summary: {
      feedPurchaseExpenditure: 4140,
      vaccineRestockingExpenditure: 1000,
      inventoryPurchaseExpenditure: 5140,
      inventoryPurchaseTransactionCount: 2,
      inventoryPurchaseTransactions: [
        { id: 'p-1', itemName: 'Tmpbc5', purchaseType: 'feed', purchaseDate: '2026-11-12', quantity: 50, unit: 'kg', unitPrice: 82.8, totalAmount: 4140 },
        { id: 'p-2', itemName: 'Vaccine A', purchaseType: 'vaccine', purchaseDate: '2026-11-13', quantity: 50, unit: 'dose', unitPrice: 20, totalAmount: 1000 },
      ],
    },
    formatCurrency,
  }));

  assert.match(markup, /<details/);
  assert.doesNotMatch(markup, /<details[^>]*open/);
  assert.match(markup, /Feed purchase expenditure/);
  assert.match(markup, /PHP 4140\.00/);
  assert.match(markup, /Vaccine restocking expenditure/);
  assert.match(markup, /PHP 1000\.00/);
  assert.match(markup, /Total inventory purchase expenditure/);
  assert.match(markup, /PHP 5140\.00/);
  assert.match(markup, /2 purchase transactions/);
  assert.match(markup, /Tmpbc5/);
  assert.match(markup, /Feed/);
  assert.match(markup, /2026-11-12/);
  assert.match(markup, /50 kg/);
  assert.match(markup, /PHP 82\.80/);
  assert.match(markup, /Vaccine A/);
  assert.match(markup, /2026-11-13/);
});

test('renders the HPSPM purchase amount, date, unit, and quantity in the financial breakdown', () => {
  const markup = renderToStaticMarkup(createElement(InventoryPurchaseBreakdown, {
    summary: {
      feedPurchaseExpenditure: 10500,
      vaccineRestockingExpenditure: 0,
      inventoryPurchaseExpenditure: 10500,
      inventoryPurchaseTransactionCount: 1,
      inventoryPurchaseTransactions: [
        { id: 'purchase-1', source: 'inventory_purchases', itemName: 'HPSPM', purchaseType: 'feed', purchaseDate: '2026-11-23', quantity: 250, unit: 'kg', unitPrice: 42, totalAmount: 10500 },
      ],
    },
    formatCurrency,
  }));

  assert.match(markup, /HPSPM/);
  assert.match(markup, /2026-11-23/);
  assert.match(markup, /250 kg/);
  assert.match(markup, /PHP 42\.00/);
  assert.match(markup, /PHP 10500\.00/);
  assert.match(markup, /1 purchase transaction/);
  assert.doesNotMatch(markup, /do not reconcile/);
});

test('renders an explicit empty state when the period contains no purchases', () => {
  const markup = renderToStaticMarkup(createElement(InventoryPurchaseBreakdown, {
    summary: {
      feedPurchaseExpenditure: 0,
      vaccineRestockingExpenditure: 0,
      inventoryPurchaseExpenditure: 0,
      inventoryPurchaseTransactionCount: 0,
      inventoryPurchaseTransactions: [],
    },
    formatCurrency,
  }));
  assert.match(markup, /No purchase transactions are recorded for this reporting period\./);
});
