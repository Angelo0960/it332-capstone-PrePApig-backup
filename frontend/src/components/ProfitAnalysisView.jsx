const INDICATORS = {
  standingValueMarginPct: ['Standing-value margin', 'percent'],
  costToStandingValuePct: ['Cost / standing value', 'percent'],
  standingValueToCostRatio: ['Value / recorded cost', 'ratio'],
  feedCostContributionPct: ['Feed cost share', 'percent'],
  vaccineCostContributionPct: ['Vaccine cost share', 'percent'],
  otherCostContributionPct: ['Other cost share', 'percent'],
  costPerActivePigPhp: ['Recorded cost / active pig', 'money'],
  costPerKgPhp: ['Recorded cost / kg', 'price'],
  periodCostRecoveryPricePerKg: ['Selected-period cost recovery price', 'price'],
};

const LABELS = {
  actualRevenue: 'Recorded sales',
  recordedExpenses: 'Expense-ledger outflows',
  operationalRecordedExpenses: 'Other operating costs',
  inventoryPurchaseExpenditure: 'Inventory purchase outflows',
  feedUsageCost: 'Feed consumption costs',
  vaccineUsageCost: 'Vaccine consumption costs',
  pigAcquisitionCost: 'Pig acquisition costs',
  totalRecordedCosts: 'Total recorded costs',
  standingWeightKg: 'Recorded pig weight',
  pricePerKg: 'Selected market price',
  activePigCount: 'Active pigs',
  soldPigCount: 'Sold pigs',
  standingValue: 'Estimated standing value',
  standingValueLessCosts: 'Standing value less recorded costs',
  realizedProfit: 'Realized profit',
  realizedProfitMarginPct: 'Realized profit margin',
  valuationChangePerPhpPerKg: 'Value change per PHP 1/kg',
};

function formatMetric(key, value, formatCurrency, formatPricePerKg) {
  if (key === 'marketPriceSensitivity' || key === 'expenseReductionScenarios') return 'See backend scenarios';
  if (value == null) return 'Unavailable';
  if (key.endsWith('Pct')) return `${Number(value).toFixed(2)}%`;
  if (key.endsWith('Ratio')) return `${Number(value).toFixed(2)}×`;
  if (key === 'valuationChangePerPhpPerKg') return formatCurrency(value);
  if (key.toLowerCase().includes('perkg') || key.toLowerCase().includes('price')) return formatPricePerKg(value);
  if (key.toLowerCase().includes('weightkg')) return `${Number(value).toLocaleString()} kg`;
  if (key.toLowerCase().includes('count')) return Number(value).toLocaleString();
  return formatCurrency(value);
}

function references(keys, indicators, formatCurrency, formatPricePerKg) {
  if (!Array.isArray(keys) || !indicators) return null;
  return keys.filter((key) => Object.hasOwn(indicators, key)).map((key) => (
    <span key={key} className="inline-flex rounded-full bg-white px-2 py-1 text-[10px] text-gray-700 ring-1 ring-gray-200">
      {LABELS[key] || key}: {formatMetric(key, indicators[key], formatCurrency, formatPricePerKg)}
    </span>
  ));
}

function analysisSection(title, section, indicators, formatCurrency, formatPricePerKg) {
  if (!section) return null;
  return (
    <section className="rounded-lg bg-white/75 p-3">
      <h5 className="mb-1 text-xs font-bold text-gray-800">{title}</h5>
      <p className="text-xs leading-5 text-gray-700">{section.interpretation}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {references(section.metricReferences, indicators, formatCurrency, formatPricePerKg)}
      </div>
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
  const sensitivityScenarios = indicators.marketPriceSensitivity?.scenarios || [];

  return (
    <div className="space-y-3">
      {ratioCards.length > 0 && <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {ratioCards.map((card) => <div key={card.key} className="rounded-lg bg-white/80 p-2">
          <span className="block text-[10px] text-gray-600">{card.label}</span>
          <strong className="text-xs text-gray-900">{card.value}</strong>
        </div>)}
      </div>}

      <div className="grid gap-2 lg:grid-cols-2">
        {analysisSection('Financial Performance', performance, indicators, formatCurrency, formatPricePerKg)}
        {analysisSection('Cost Efficiency', costEfficiency, indicators, formatCurrency, formatPricePerKg)}
        {analysisSection('Profitability', profitability, indicators, formatCurrency, formatPricePerKg)}
        {sensitivity && <section className="rounded-lg bg-white/75 p-3">
          <h5 className="mb-1 text-xs font-bold text-gray-800">Market Price Sensitivity</h5>
          <p className="text-xs leading-5 text-gray-700">{sensitivity.interpretation}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">{references(sensitivity.metricReferences, indicators, formatCurrency, formatPricePerKg)}</div>
          {sensitivityScenarios.length > 0 && <ul className="mt-2 space-y-1 text-[10px] text-gray-700">
            {sensitivityScenarios.map((scenario, index) => <li key={`${scenario.priceChangePct}-${index}`}>
              {Number(scenario.priceChangePct) > 0 ? '+' : ''}{scenario.priceChangePct}% price change → {formatCurrency(scenario.estimatedValue)} estimated value ({scenario.valueChangePhp >= 0 ? '+' : ''}{formatCurrency(scenario.valueChangePhp)} vs. current)
            </li>)}
          </ul>}
        </section>}
      </div>

      {Array.isArray(indicators.expenseReductionScenarios) && indicators.expenseReductionScenarios.length > 0 && <section className="rounded-lg bg-white/75 p-3">
        <h5 className="mb-2 text-xs font-bold text-gray-800">Backend-calculated cost-reduction examples</h5>
        <div className="flex flex-wrap gap-2 text-[10px] text-gray-700">{indicators.expenseReductionScenarios.map((scenario) => <span key={scenario.reductionPct} className="rounded-full bg-white px-2 py-1 ring-1 ring-gray-200">
          {scenario.reductionPct}% reduction: save {formatCurrency(scenario.savingsPhp)}; remaining costs {formatCurrency(scenario.remainingCostsPhp)}
        </span>)}</div>
      </section>}
      {analysis && <div className="grid gap-2 lg:grid-cols-2">
        <section className="rounded-lg bg-white/75 p-3">
          <h5 className="mb-1 text-xs font-bold text-gray-800">Financial Risk · {analysis.riskLevel}</h5>
          <ul className="list-disc space-y-1 pl-4 text-xs leading-5 text-gray-700">{analysis.riskReasons?.map((reason, index) => <li key={index}>
            {reason.reason}
            <div className="mt-1 flex flex-wrap gap-1">{references(reason.metricReferences, indicators, formatCurrency, formatPricePerKg)}</div>
          </li>)}</ul>
        </section>
        <section className="rounded-lg bg-white/75 p-3">
          <h5 className="mb-1 text-xs font-bold text-gray-800">Recommendations</h5>
          <p className="text-xs leading-5 text-gray-700">{analysis.suggestion}</p>
          <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-5 text-gray-700">{analysis.actions?.map((action, index) => <li key={index}>
            <strong>{action.action}</strong>
            <div className="mt-1 flex flex-wrap gap-1">{references(action.metricReferences, indicators, formatCurrency, formatPricePerKg)}</div>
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
