import { createElement as h, useState } from 'react';
import { getPigWeightHistoryRows, paginatePigWeightHistoryRows } from '../utils/pigWeightHistory.js';

const columns = ['Weigh-in date', 'Age', 'Weight', 'Change'];
const PAGE_SIZE = 10;

const HistoryMessage = ({ children, tone = 'default' }) => h('p', {
  className: `text-sm ${tone === 'warning' ? 'text-amber-800' : 'text-gray-600'}`,
}, children);

export default function PigWeightHistoryTable({ pig }) {
  const [pageState, setPageState] = useState({ pigId: pig?.id, page: 1 });
  const rows = getPigWeightHistoryRows(pig).reverse();

  if (pig?.weight_history_available === false) {
    return h(HistoryMessage, { tone: 'warning' }, 'Weight history is not configured yet. Apply the pig weight-history database migrations to enable it.');
  }
  if (rows.length === 0) {
    return h(HistoryMessage, null, 'No recorded weigh-ins yet. A current weight is not shown as historical data.');
  }

  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const requestedPage = pageState.pigId === pig?.id ? pageState.page : 1;
  const historyPage = paginatePigWeightHistoryRows(rows, Math.min(requestedPage, pageCount), PAGE_SIZE);

  return h('div', { className: 'w-full overflow-hidden rounded-xl border border-gray-200 bg-white' },
    [
      h('table', { className: 'w-full table-fixed text-left text-xs sm:text-sm', key: 'table' }, [
      h('caption', { className: 'sr-only', key: 'caption' }, `Weight history for pig ${pig?.pig_identifier || 'unknown'}`),
      h('colgroup', { key: 'columns' }, ['30%', '15%', '25%', '30%'].map((width, index) => h('col', {
        style: { width },
        key: index,
      }))),
      h('thead', { className: 'bg-gray-50 text-[9px] uppercase leading-tight tracking-wide text-gray-600 sm:text-xs', key: 'head' },
        h('tr', null, columns.map((column) => h('th', {
          scope: 'col',
          className: 'break-words px-1 py-2 font-semibold sm:px-3 sm:py-3',
          key: column,
        }, column))),
      ),
      h('tbody', { className: 'divide-y divide-gray-100 text-[10px] leading-snug sm:text-sm', key: 'body' }, historyPage.rows.map((row) => {
        const changeClass = row.changeKg === null
          ? 'text-gray-500'
          : row.changeKg >= 0 ? 'text-green-700' : 'text-red-700';
        const changeText = row.changeKg === null
          ? '—'
          : `${row.changeKg > 0 ? '+' : ''}${row.changeKg.toFixed(2)} kg`;
        const ageText = row.ageDays === null || !Number.isFinite(row.ageDays) ? '—' : `${row.ageDays} days`;
        const feedCalculatedNote = row.recordSource === 'feed_calculated'
          ? 'Estimated from recorded feed usage; not a physical weigh-in.'
          : null;
        return h('tr', { key: row.recordId }, [
          h('td', { className: 'break-words px-1 py-2 text-gray-700 sm:px-3 sm:py-3', key: 'date' }, row.weighInDate || 'Date unavailable'),
          h('td', { className: 'break-words px-1 py-2 text-gray-700 sm:px-3 sm:py-3', key: 'age' }, ageText),
          h('td', {
            className: 'break-words px-1 py-2 font-semibold text-gray-900 sm:px-3 sm:py-3',
            title: feedCalculatedNote || undefined,
            'aria-label': feedCalculatedNote
              ? `${row.recordedWeight.toFixed(2)} kg, estimated from recorded feed usage; not a physical weigh-in.`
              : undefined,
            key: 'weight',
          }, `${row.recordedWeight.toFixed(2)} kg`),
          h('td', { className: `break-words px-1 py-2 font-semibold ${changeClass} sm:px-3 sm:py-3`, key: 'change' }, changeText),
        ]);
      })),
      ]),
      h('nav', {
        'aria-label': 'Weight history pages',
        className: 'flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 px-3 py-2 text-xs text-gray-600',
        key: 'pagination',
      }, [
        h('p', { className: 'm-0', 'aria-live': 'polite', key: 'summary' }, [
          `Showing ${historyPage.startIndex + 1}–${historyPage.startIndex + historyPage.rows.length} of ${historyPage.total} weigh-ins · Page ${historyPage.page} of ${historyPage.pageCount}`,
        ]),
        h('div', { className: 'flex items-center gap-2', key: 'controls' }, [
          h('button', {
            type: 'button',
            'aria-label': 'Previous page',
            className: 'rounded border border-gray-300 px-2 py-1 font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50',
            disabled: historyPage.page === 1,
            onClick: () => setPageState({ pigId: pig?.id, page: historyPage.page - 1 }),
            key: 'previous',
          }, 'Previous'),
          h('button', {
            type: 'button',
            'aria-label': 'Next page',
            className: 'rounded border border-gray-300 px-2 py-1 font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50',
            disabled: historyPage.page === historyPage.pageCount,
            onClick: () => setPageState({ pigId: pig?.id, page: historyPage.page + 1 }),
            key: 'next',
          }, 'Next'),
        ]),
      ]),
    ],
  );
}
