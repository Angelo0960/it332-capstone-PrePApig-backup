import { createElement as h } from 'react';

const currency = (value, formatCurrency) => value == null || !Number.isFinite(Number(value))
  ? 'Unavailable'
  : formatCurrency(Number(value));

const quantityLabel = (transaction) => {
  const quantity = Number(transaction.quantity);
  if (!Number.isFinite(quantity)) return 'Unavailable';
  return `${quantity.toLocaleString('en-PH', { maximumFractionDigits: 3 })} ${transaction.unit || ''}`.trim();
};

const dateLabel = (value) => typeof value === 'string' ? value.slice(0, 10) : 'Unavailable';

export default function InventoryPurchaseBreakdown({ summary, formatCurrency }) {
  const transactions = Array.isArray(summary?.inventoryPurchaseTransactions)
    ? summary.inventoryPurchaseTransactions
    : [];
  const count = Number(summary?.inventoryPurchaseTransactionCount) || 0;
  const knownTransactionTotal = transactions.every((transaction) => Number.isFinite(Number(transaction.totalAmount)))
    ? Math.round((transactions.reduce((sum, transaction) => sum + Number(transaction.totalAmount), 0) + Number.EPSILON) * 100) / 100
    : null;
  const summaryTotal = summary?.inventoryPurchaseExpenditure;
  const totalsReconcile = summaryTotal != null && knownTransactionTotal != null
    && Math.abs(Number(summaryTotal) - knownTransactionTotal) < 0.005;

  return h('details', { className: 'mt-2 rounded-lg border border-white/40 bg-white/35 px-3 py-2 text-xs' },
    h('summary', { className: 'cursor-pointer select-none font-semibold text-gray-700' },
      `View purchase breakdown (${count} ${count === 1 ? 'transaction' : 'purchase transactions'})`),
    h('div', { className: 'mt-3 space-y-2', 'aria-label': 'Inventory purchase expenditure breakdown' },
      h('div', { className: 'space-y-1' },
        h('div', { className: 'flex justify-between gap-3' }, h('span', null, 'Feed purchase expenditure'), h('strong', null, currency(summary?.feedPurchaseExpenditure, formatCurrency))),
        h('div', { className: 'flex justify-between gap-3' }, h('span', null, 'Vaccine restocking expenditure'), h('strong', null, currency(summary?.vaccineRestockingExpenditure, formatCurrency))),
        h('div', { className: 'flex justify-between gap-3 border-t border-white/40 pt-1 font-semibold' }, h('span', null, 'Total inventory purchase expenditure'), h('strong', null, currency(summaryTotal, formatCurrency))),
        h('div', { className: 'text-gray-600' }, `${count} purchase ${count === 1 ? 'transaction' : 'transactions'}`)),
      !totalsReconcile && summaryTotal != null && knownTransactionTotal != null
        ? h('p', { className: 'text-amber-800', role: 'status' }, 'The listed transaction amounts do not reconcile with the reported purchase total. Verify the report data before relying on this breakdown.')
        : null,
      count > transactions.length
        ? h('p', { className: 'text-amber-800', role: 'status' }, 'Some purchase records have missing or invalid amounts and are not shown as contributing transactions; the summary marks the total unavailable when reconciliation cannot be completed.')
        : null,
      transactions.length === 0
        ? h('p', { className: 'text-gray-600' }, 'No purchase transactions are recorded for this reporting period.')
        : h('div', { className: 'overflow-x-auto' },
          h('table', { className: 'w-full table-fixed text-left' },
            h('caption', { className: 'sr-only' }, 'Inventory purchase transactions included in this reporting period'),
            h('thead', null,
              h('tr', { className: 'border-b border-white/50 text-gray-600' },
                h('th', { scope: 'col', className: 'w-[24%] py-2 pr-2' }, 'Item'),
                h('th', { scope: 'col', className: 'w-[14%] py-2 pr-2' }, 'Category'),
                h('th', { scope: 'col', className: 'w-[18%] py-2 pr-2' }, 'Date'),
                h('th', { scope: 'col', className: 'w-[14%] py-2 pr-2' }, 'Quantity'),
                h('th', { scope: 'col', className: 'w-[15%] py-2 pr-2' }, 'Unit price'),
                h('th', { scope: 'col', className: 'w-[15%] py-2 text-right' }, 'Total'))),
            h('tbody', null, transactions.map((transaction) => h('tr', {
              key: `${transaction.source || 'purchase'}:${transaction.id}`,
              className: 'border-b border-white/30 align-top text-gray-800',
            },
            h('td', { className: 'break-words py-2 pr-2' }, transaction.itemName || 'Unnamed item'),
            h('td', { className: 'break-words py-2 pr-2' }, transaction.purchaseType === 'feed' ? 'Feed' : transaction.purchaseType === 'vaccine' ? 'Vaccine' : 'Inventory'),
            h('td', { className: 'break-words py-2 pr-2' }, dateLabel(transaction.purchaseDate)),
            h('td', { className: 'break-words py-2 pr-2' }, quantityLabel(transaction)),
            h('td', { className: 'break-words py-2 pr-2' }, currency(transaction.unitPrice, formatCurrency)),
            h('td', { className: 'break-words py-2 text-right font-semibold' }, currency(transaction.totalAmount, formatCurrency)))))))));
}
