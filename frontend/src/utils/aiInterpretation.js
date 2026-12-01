const clean = value => typeof value === 'string' ? value.trim() : '';
const unique = values => [...new Map(values.map(clean).filter(Boolean).map(v => [v.toLowerCase().replace(/[.!?]+$/, ''), v])).values()];
export function toInterpretation(analysis, kind) {
  if (!analysis) return null;
  const profit = kind === 'profit';
  const paragraphs = profit ? [
    unique([analysis.financialPerformance?.interpretation, analysis.profitability?.interpretation]).join(' '),
    unique([analysis.costEfficiency?.interpretation, analysis.marketPriceSensitivity?.interpretation]).join(' '),
  ] : [clean(analysis.analysis), clean(analysis.suggestion)];
  const actions = unique((analysis.actions || []).map(a => typeof a === 'string' ? a : a?.action));
  if (!actions.length && profit && clean(analysis.suggestion)) actions.push(clean(analysis.suggestion));
  return { paragraphs: paragraphs.filter(Boolean), recommendations: actions.slice(0, 3), limitations: unique(analysis.limitations || []).join(' ') };
}
