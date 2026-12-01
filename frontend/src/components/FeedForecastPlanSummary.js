import { createElement as h } from 'react';

export default function FeedForecastPlanSummary({ metrics, stockSnapshot, formatCurrency }) {
  if (!metrics) return null;

  return h('div', { className: 'bg-white/90 border border-[#dbeafe] rounded-xl p-4 mb-3 shadow-sm' },
    h('div', { className: 'flex flex-wrap items-center justify-between gap-2 mb-2' },
      h('span', { className: 'text-sm font-bold text-[#252838]' }, 'Backend-calculated feed plan'),
      h('span', { className: 'text-[10px] text-[#555B6E]' }, `week of ${metrics.date}`)),
    h('div', { className: 'flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#252838]' },
      h('span', null, 'Total projected need: ', h('strong', null, `${metrics.totalForecastKg} kg`)),
      h('span', null, '50 kg bag equivalent: ', h('strong', null, metrics.bagEquivalent)),
      h('span', null, 'Rounded whole bags for total need: ', h('strong', null, metrics.wholeBagsForTotalNeed)),
      h('span', null, 'Estimated consumption cost: ', h('strong', null, formatCurrency(metrics.estimatedCostPhp)))),
    metrics.reconciliationStatus === 'partial'
      ? h('p', { className: 'mt-2 text-[10px] text-amber-800' }, 'This total is partial because one or more feed types have no usable forecast history.')
      : null,
    h('p', { className: 'mt-1 text-[10px] text-[#555B6E]' }, 'Whole-bag count covers the total projected need before considering stock; cost uses each ration type’s latest available uploaded price records.'),
    metrics.costStatus === 'unavailable_missing_ration_price'
      ? h('p', { className: 'mt-1 text-[10px] text-amber-800' }, 'Cost is unavailable because a projected feed type has no usable uploaded price record.')
      : null,
    stockSnapshot
      ? h('div', { className: 'mt-3 border-t border-gray-200 pt-2 text-[10px] text-[#555B6E]' },
        h('p', null, 'Recorded feed stock: ', h('strong', null, stockSnapshot.totalRecordedStockKg == null ? 'unavailable' : `${stockSnapshot.totalRecordedStockKg} kg total`)))
      : null);
}
