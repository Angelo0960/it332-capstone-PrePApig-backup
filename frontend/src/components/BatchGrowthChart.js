import { createElement as h } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export const GrowthTooltip = ({ active, payload = [], label }) => {
  if (!active || payload.length === 0) return null;
  return h('div', { className: 'rounded-xl border border-gray-200 bg-white p-3 text-xs shadow-lg' }, [
    h('p', { className: 'mb-2 font-semibold text-gray-900', key: 'age' }, `Age: ${label} days`),
    ...payload.map((item) => {
      const details = item.payload?.sources?.[item.dataKey];
      if (!details) return null;
      return h('div', { className: 'mb-2 last:mb-0', key: item.dataKey }, [
        h('p', { className: 'm-0 font-semibold text-gray-900', key: 'batch' }, `Batch: ${details.batchName}`),
        h('p', { className: 'm-0 text-gray-700', key: 'weight' }, `Average weight: ${Number(item.value).toFixed(2)} kg/pig`),
        h('p', { className: 'm-0 text-gray-600', key: 'source' }, `Weight source: ${details.weightSourceLabel}`),
      ]);
    }),
  ]);
};

export default function BatchGrowthChart({ model = { series: [], data: [] }, loading = false, available = true, message = '' }) {
  const series = Array.isArray(model.series) ? model.series : [];
  const data = Array.isArray(model.data) ? model.data : [];

  return h('section', {
    className: 'mb-4 rounded-2xl border border-white/60 bg-white/45 p-4 shadow-lg backdrop-blur-xl',
    'aria-labelledby': 'batch-growth-title',
  }, [
    h('div', { className: 'mb-3', key: 'header' }, [
      h('h3', { id: 'batch-growth-title', className: 'font-semibold text-gray-900', key: 'title' }, 'Pig Growth Trend'),
      h('p', { className: 'mt-1 text-[10px] leading-4 text-gray-600', key: 'subtitle' }, 'Average pig weight progression by age (kg/pig).'),
    ]),
    loading
      ? h('p', { className: 'rounded-xl bg-white/70 px-3 py-5 text-sm text-gray-600', role: 'status', key: 'loading' }, 'Loading recorded growth history…')
      : !available
        ? h('p', { className: 'rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-4 text-sm text-amber-900', role: 'status', key: 'unavailable' }, message || 'Pig growth history is unavailable. Apply the pig weight-history migrations to enable this chart.')
        : data.length === 0 || series.length === 0
          ? h('p', { className: 'rounded-xl bg-white/70 px-3 py-5 text-sm text-gray-600', key: 'empty' }, 'No recorded weight history is available for this selection. Current weights are not treated as historical growth.')
          : h('div', { key: 'chart-content' }, [
            h('div', { className: 'mb-3 flex flex-wrap gap-x-4 gap-y-2 text-[10px] font-medium text-gray-700', 'aria-label': 'Batch and weight-source legend', key: 'legend' },
              series.map((item) => h('span', { className: 'inline-flex items-center gap-1.5', key: `${item.batchId}-${item.source}` }, [
                h('span', {
                  className: 'inline-block w-5',
                  style: { borderBottom: `2px ${item.strokeDasharray ? 'dashed' : 'solid'} ${item.color}` },
                  'aria-hidden': 'true',
                  key: 'swatch',
                }),
                item.name,
              ])),
            ),
            h('div', { role: 'img', 'aria-label': 'Line chart. X-axis: Age (days). Y-axis: Average Weight (kg/pig). Solid lines show measured weights and verified batch-start baselines; dashed lines show FCR-based estimates for each batch.', key: 'plot' },
              h(ResponsiveContainer, { width: '100%', height: 260 },
                h(LineChart, { data, margin: { top: 8, right: 12, left: 4, bottom: 22 } }, [
                  h(CartesianGrid, { strokeDasharray: '3 3', stroke: '#E5E7EB', vertical: false, key: 'grid' }),
                  h(XAxis, {
                    type: 'number', dataKey: 'age_days', domain: ['dataMin', 'dataMax'], allowDecimals: false,
                    tick: { fontSize: 9 }, stroke: '#9CA3AF', tickLine: false, axisLine: false, minTickGap: 18,
                    label: { value: 'Age (days)', position: 'insideBottom', offset: -12, style: { fontSize: 10 } }, key: 'x',
                  }),
                  h(YAxis, {
                    tick: { fontSize: 9 }, stroke: '#9CA3AF', tickLine: false, axisLine: false, width: 54,
                    label: { value: 'Average Weight (kg/pig)', angle: -90, position: 'insideLeft', style: { fontSize: 9, textAnchor: 'middle' } }, key: 'y',
                  }),
                  h(Tooltip, { content: h(GrowthTooltip), key: 'tooltip' }),
                  ...series.map((item) => h(Line, {
                    type: 'monotone',
                    dataKey: item.dataKey,
                    name: item.name,
                    stroke: item.color,
                    strokeWidth: 2.5,
                    strokeDasharray: item.strokeDasharray,
                    isAnimationActive: false,
                    dot: { r: 3 },
                    activeDot: { r: 5 },
                    connectNulls: true,
                    key: `${item.batchId}-${item.source}`,
                  })),
                ]),
              ),
            ),
            h('p', { className: 'mt-2 text-[10px] leading-4 text-gray-600', key: 'note' }, 'Solid lines show measured weights and verified batch-start baselines; dashed lines show FCR-based estimates derived from recorded feed usage and are not physical weigh-ins. Only verified baselines are included; missing ages are not interpolated.'),
          ]),
  ]);
}
