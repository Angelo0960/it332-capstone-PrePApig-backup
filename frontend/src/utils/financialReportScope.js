export const buildFinancialReportScope = ({
  apiBase,
  ownerKey,
  from,
  to,
  batchId,
  selectedPricePerKg,
  referencePricePerKg,
  priceSource,
}) => {
  const query = new URLSearchParams({ from, to });
  if (batchId) query.set('batch_id', String(batchId));
  if (Number.isFinite(selectedPricePerKg) && selectedPricePerKg > 0) {
    query.set('selected_price_per_kg', String(selectedPricePerKg));
  }
  if (Number.isFinite(referencePricePerKg) && referencePricePerKg > 0) {
    query.set('reference_price_per_kg', String(referencePricePerKg));
  }
  if (selectedPricePerKg > 0 && priceSource) query.set('price_source', priceSource);

  const url = `${apiBase}/reports/financial?${query.toString()}`;
  return { key: `${ownerKey}|${url}`, url };
};

export const getFinancialDataForScope = (result, scopeKey) => (
  result?.scopeKey === scopeKey ? result.data : null
);
