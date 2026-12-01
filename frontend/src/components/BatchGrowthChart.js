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

const GrowthTooltip = ({ active, payload = [], label }) => {
  if (!active || payload.length === 0) return null;
  return h('div', { className: 'rounded-xl border border-gray-200 bg-white p-3 text-xs shadow-lg' }, [
    h('p', { className: 'mb-2 font-semibold text-gray-900', key: 'date' }, label),
    ...payload.map((item) => {
      const value = Number(item.value);
      const sampleCount = item.payload?.samples?.[item.dataKey];
      return h('p', { className: 'm-0 flex items-center gap-2 text-gray-700', key: item.dataKey }, [
        h('span', { className: 'h-2 w-2 rounded-full', style: { backgroundColor: item.color }, key: 'dot' }),
        `${item.name}: ${value.toFixed(2)} kg/pig · ${sampleCount} ${sampleCount === 1 ? 'pig' : 'pigs'}`,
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
      h('h3', { id: 'batch-growth-title', className: 'font-semibold text-gray-900', key: 'title' }, 'Pig Growth by Batch'),
      h('p', { className: 'mt-1 text-[10px] leading-4 text-gray-600', key: 'subtitle' }, 'Average recorded weight per pig over time (kg/pig).'),
    ]),
    loading
      ? h('p', { className: 'rounded-xl bg-white/70 px-3 py-5 text-sm text-gray-600', role: 'status', key: 'loading' }, 'Loading recorded growth history…')
      : !available
        ? h('p', { className: 'rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-4 text-sm text-amber-900', role: 'status', key: 'unavailable' }, message || 'Pig growth history is unavailable. Apply the pig weight-history migrations to enable this chart.')
        : data.length === 0 || series.length === 0
          ? h('p', { className: 'rounded-xl bg-white/70 px-3 py-5 text-sm text-gray-600', key: 'empty' }, 'No recorded weight history is available for this selection. Current weights are not treated as historical growth.')
          : h('div', { key: 'chart-content' }, [
            h('div', { className: 'mb-3 flex flex-wrap gap-x-4 gap-y-2 text-[10px] font-medium text-gray-700', 'aria-label': 'Batch legend', key: 'legend' },
              series.map((item) => h('span', { className: 'inline-flex items-center gap-1.5', key: item.batchId }, [
                h('span', { className: 'inline-block h-2.5 w-2.5 rounded-full', style: { backgroundColor: item.color }, 'aria-hidden': 'true', key: 'swatch' }),
                item.name,
              ])),
            ),
            h('div', { role: 'img', 'aria-label': 'Line chart comparing average recorded pig weight by batch and date.', key: 'plot' },
              h(ResponsiveContainer, { width: '100%', height: 240 },
                h(LineChart, { data, margin: { top: 8, right: 12, left: -8, bottom: 4 } }, [
                  h(CartesianGrid, { strokeDasharray: '3 3', stroke: '#E5E7EB', vertical: false, key: 'grid' }),
                  h(XAxis, { dataKey: 'date', tick: { fontSize: 9 }, stroke: '#9CA3AF', tickLine: false, axisLine: false, minTickGap: 18, key: 'x' }),
                  h(YAxis, { tick: { fontSize: 10 }, stroke: '#9CA3AF', tickLine: false, axisLine: false, width: 42, label: { value: 'kg/pig', angle: -90, position: 'insideLeft', style: { fontSize: 9 } }, key: 'y' }),
                  h(Tooltip, { content: h(GrowthTooltip), key: 'tooltip' }),
                  ...series.map((item) => h(Line, {
                    type: 'monotone',
                    dataKey: item.dataKey,
                    name: item.name,
                    stroke: item.color,
                    strokeWidth: 2.5,
                    dot: { r: 3 },
                    activeDot: { r: 5 },
                    connectNulls: false,
                    key: item.batchId,
                  })),
                ]),
              ),
            ),
            h('p', { className: 'mt-2 text-[10px] leading-4 text-gray-600', key: 'note' }, 'Each date averages only pigs with recorded weights on that date. Feed-derived estimates and unverified legacy baselines are excluded; missing dates are not interpolated.'),
          ]),
  ]);
}
