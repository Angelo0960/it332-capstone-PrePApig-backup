import { createElement as h } from 'react';
import { getPigWeightHistoryRows } from '../utils/pigWeightHistory.js';

const columns = ['Weigh-in date', 'Age', 'Weight', 'Change', 'Record type'];

const HistoryMessage = ({ children, tone = 'default' }) => h('p', {
  className: `text-sm ${tone === 'warning' ? 'text-amber-800' : 'text-gray-600'}`,
}, children);

export default function PigWeightHistoryTable({ pig }) {
  const rows = getPigWeightHistoryRows(pig);

  if (pig?.weight_history_available === false) {
    return h(HistoryMessage, { tone: 'warning' }, 'Weight history is not configured yet. Apply the pig weight-history database migrations to enable it.');
  }
  if (rows.length === 0) {
    return h(HistoryMessage, null, 'No recorded weigh-ins yet. A current weight is not shown as historical data.');
  }

  return h('div', { className: 'overflow-x-auto rounded-xl border border-gray-200 bg-white' },
    h('table', { className: 'min-w-[620px] w-full text-left text-sm' }, [
      h('caption', { className: 'sr-only', key: 'caption' }, `Weight history for pig ${pig?.id || 'unknown'}`),
      h('thead', { className: 'bg-gray-50 text-xs uppercase tracking-wide text-gray-600', key: 'head' },
        h('tr', null, columns.map((column) => h('th', {
          scope: 'col',
          className: 'px-3 py-3 font-semibold',
          key: column,
        }, column))),
      ),
      h('tbody', { className: 'divide-y divide-gray-100', key: 'body' }, rows.map((row) => {
        const changeClass = row.changeKg === null
          ? 'text-gray-500'
          : row.changeKg >= 0 ? 'text-green-700' : 'text-red-700';
        const changeText = row.changeKg === null
          ? '—'
          : `${row.changeKg > 0 ? '+' : ''}${row.changeKg.toFixed(2)} kg`;
        const ageText = row.ageDays === null || !Number.isFinite(row.ageDays) ? '—' : `${row.ageDays} days`;
        const recordType = row.isBaseline ? row.baselineLabel || 'Baseline snapshot' : 'Recorded weigh-in';
        return h('tr', { key: row.recordId }, [
          h('td', { className: 'whitespace-nowrap px-3 py-3 text-gray-700', key: 'date' }, row.weighInDate || 'Date unavailable'),
          h('td', { className: 'whitespace-nowrap px-3 py-3 text-gray-700', key: 'age' }, ageText),
          h('td', { className: 'whitespace-nowrap px-3 py-3 font-semibold text-gray-900', key: 'weight' }, `${row.recordedWeight.toFixed(2)} kg`),
          h('td', { className: `whitespace-nowrap px-3 py-3 font-semibold ${changeClass}`, key: 'change' }, changeText),
          h('td', { className: 'px-3 py-3 text-gray-700', key: 'type' }, recordType),
        ]);
      })),
    ]),
  );
}
