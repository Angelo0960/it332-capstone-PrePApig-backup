import { toInterpretation } from '../utils/aiInterpretation.js';

export default function AIInterpretation({ analysis, kind }) {
  const content = toInterpretation(analysis, kind);
  if (!content) return null;
  return (
    <div className="space-y-3 text-left text-sm leading-6 text-[#252838]">
      {content.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
      {content.recommendations.length > 0 && <section>
        <h5 className="font-semibold text-[#ad1457]">Recommendations</h5>
        <ul className="list-disc space-y-1 pl-5">{content.recommendations.map(action => <li key={action}>{action}</li>)}</ul>
      </section>}
      <p className="border-t border-gray-200 pt-2 text-xs leading-5 text-gray-600">
        {kind === 'profit' ? 'Estimated standing value is not realized profit.' : 'Forecasts are estimates based on historical consumption; actual requirements may vary.'}
        {content.limitations && ` ${content.limitations}`}
      </p>
    </div>
  );
}
