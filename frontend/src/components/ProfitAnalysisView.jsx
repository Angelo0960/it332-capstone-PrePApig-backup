const INDICATORS = {
  standingValueMarginPct: ['Standing-value margin', 'percent'],
  feedCostContributionPct: ['Feed cost share', 'percent'],
  periodCostRecoveryPricePerKg: ['Period cost recovery / kg', 'price'],
};

function analysisSection(title, section) {
  if (!section) return null;
  return (
    <section className="rounded-lg bg-white/75 p-3">
      <h5 className="mb-1 text-xs font-bold text-gray-800">{title}</h5>
      <p className="text-xs leading-5 text-gray-700">{section.interpretation}</p>
    </section>
  );
}

export default function ProfitAnalysisView({ deterministic, analysis, formatCurrency, formatPricePerKg }) {
  const indicators = deterministic?.financialIndicators || {};
  const ratioCards = Object.entries(INDICATORS)
    .filter(([key]) => indicators[key] != null)
    .map(([key, [label, kind]]) => ({ key, label, value: kind === 'percent'
      ? `${Number(indicators[key]).toFixed(2)}%`
      : kind === 'ratio' ? `${Number(indicators[key]).toFixed(2)}×`
        : kind === 'price' ? formatPricePerKg(indicators[key]) : formatCurrency(indicators[key]) }));
  const performance = analysis?.financialPerformance;
  const costEfficiency = analysis?.costEfficiency;
  const profitability = analysis?.profitability;
  const sensitivity = analysis?.marketPriceSensitivity;
  const savingsScenario = indicators.expenseReductionScenarios?.find((scenario) => Number(scenario.reductionPct) === 10);
  const sensitivityScenarios = indicators.marketPriceSensitivity?.scenarios || [];

  return (
    <div className="space-y-3">
      {ratioCards.length > 0 && <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {ratioCards.map((card) => <div key={card.key} className="rounded-lg bg-white/80 p-2">
          <span className="block text-[10px] text-gray-600">{card.label}</span>
          <strong className="text-xs text-gray-900">{card.value}</strong>
        </div>)}
      </div>}

      <div className="grid gap-2 lg:grid-cols-2">
        {analysisSection('Financial Performance', performance)}
        {analysisSection('Cost Efficiency', costEfficiency)}
        {analysisSection('Profitability', profitability)}
        {sensitivity && <section className="rounded-lg bg-white/75 p-3">
          <h5 className="mb-1 text-xs font-bold text-gray-800">Market Price Sensitivity</h5>
          <p className="text-xs leading-5 text-gray-700">{sensitivity.interpretation}</p>

          {sensitivityScenarios.length > 0 && <ul className="mt-2 space-y-1 text-[10px] text-gray-700">
            {sensitivityScenarios.map((scenario, index) => <li key={`${scenario.priceChangePct}-${index}`}>
              {Number(scenario.priceChangePct) > 0 ? '+' : ''}{scenario.priceChangePct}% price change → {formatCurrency(scenario.estimatedValue)} estimated value ({scenario.valueChangePhp >= 0 ? '+' : ''}{formatCurrency(scenario.valueChangePhp)} vs. current)
            </li>)}
          </ul>}
        </section>}
      </div>

      {savingsScenario && <section className="rounded-lg bg-white/75 px-3 py-2 text-xs text-gray-700">
        <strong className="mr-1 text-gray-800">10% cost-saving example:</strong>
        Save {formatCurrency(savingsScenario.savingsPhp)}; remaining recorded costs {formatCurrency(savingsScenario.remainingCostsPhp)}.
      </section>}
      {analysis && <div className="grid gap-2 lg:grid-cols-2">
        <section className="rounded-lg bg-white/75 p-3">
          <h5 className="mb-1 text-xs font-bold text-gray-800">Financial Risk · {analysis.riskLevel}</h5>
          <ul className="list-disc space-y-1 pl-4 text-xs leading-5 text-gray-700">{analysis.riskReasons?.map((reason, index) => <li key={index}>
            {reason.reason}

          </li>)}</ul>
        </section>
        <section className="rounded-lg bg-white/75 p-3">
          <h5 className="mb-1 text-xs font-bold text-gray-800">Recommendations</h5>
          <p className="text-xs leading-5 text-gray-700">{analysis.suggestion}</p>
          <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-5 text-gray-700">{analysis.actions?.map((action, index) => <li key={index}>
            <strong>{action.action}</strong>

          </li>)}</ul>
        </section>
      </div>}
      {analysis?.limitations?.length > 0 && <section className="rounded-lg border border-amber-200 bg-amber-50/70 p-3">
        <h5 className="mb-1 text-xs font-bold text-amber-900">Data Limitations</h5>
        <ul className="list-disc space-y-1 pl-4 text-xs leading-5 text-amber-900">{analysis.limitations.map((item, index) => <li key={index}>{item}</li>)}</ul>
      </section>}
    </div>
  );
}
