import { useMemo, useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Download,
  Share,
  Home,
  FileText,
  MapPin,
  Sparkles,
  RefreshCw,

  ChevronDown,

} from 'lucide-react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  ResponsiveContainer,
  Tooltip,
  CartesianGrid,
  Legend,
  ReferenceLine,
  ErrorBar,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import backgroundImage from '../../src/assets/Gemini_Generated_Image_o4e5bbo4e5bbo4e5.webp';
import BottomNav from '../components/BottomNav';
import ProfitAnalysisView from '../components/ProfitAnalysisView.jsx';
import AIInterpretation from '../components/AIInterpretation.jsx';
import InventoryPurchaseBreakdown from '../components/InventoryPurchaseBreakdown.js';
import BatchGrowthChart from '../components/BatchGrowthChart.js';
import FeedForecastPlanSummary from '../components/FeedForecastPlanSummary.js';
// ─── IMPORT FROM CENTRAL api.js ───────────────────────────────
import { API_BASE, getAuthHeaders } from '../api.js';
import { formatCurrency, formatPricePerKg } from '../utils/formatters.js';
import { getUserCacheKey, readCache, writeCache } from '../utils/cache.js';
import { buildBatchDisplayNames } from '../utils/batchNames.js';
import { buildBatchGrowthChartModel, buildBatchGrowthCsvRows, csvCell } from '../utils/batchGrowthChart.js';
import { readAnalysis, retainAnalysis, analysisIsOlder } from '../utils/reportAiMemory.js';
import { getAiErrorMessage } from '../utils/aiErrorMessages.js';
import { isCurrentAiRequest } from '../utils/aiRequestState.js';
import {
  requestFinancialReport,
  subscribeToFinancialDataChanges,
} from '../utils/financialRefresh.js';
import {
  buildFinancialReportScope,
  getFinancialDataForScope,
} from '../utils/financialReportScope.js';

// ────────────────────────────────────────────────────────────────

const DEFAULT_PRICE_LOCATIONS = ['Lemery', 'Calaca', 'Tuy', 'Balayan', 'Lian', 'Nasugbu', 'Taal'];
const DEFAULT_PRICE_POINTS = [];
const EMPTY_BATCH_GROWTH_HISTORY = {
  loading: true,
  available: true,
  batches: [],
  data: [],
  message: '',
};
const hasDisplayablePrice = (point) => {
  const price = Number(point?.pricePhpPerKg);
  const hasPrice = point?.pricePhpPerKg != null && Number.isFinite(price) && price > 0;
  const min = Number(point?.priceMinPhpPerKg);
  const max = Number(point?.priceMaxPhpPerKg);
  const hasRange = point?.priceMinPhpPerKg != null && point?.priceMaxPhpPerKg != null
    && Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min;
  return hasPrice || hasRange;
};
const availablePricePoints = (points) => (
  Array.isArray(points)
    ? points.filter((point) =>
        hasDisplayablePrice(point)
        && point.sourceType === 'official_statistic'
        && point.sourceKind === 'official_statistic'
        && point.verificationStatus === 'official_source'
      )
    : []
);



const localDateString = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const getReportDateQuery = (dateRange) => {
  const custom = /^Custom: (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})$/.exec(dateRange);
  if (custom) return `from=${custom[1]}&to=${custom[2]}`;
  const end = new Date();
  const start = new Date(end);
  if (dateRange === 'This month') start.setDate(1);
  else if (dateRange === 'Last 90 days') start.setDate(start.getDate() - 89);
  else start.setDate(start.getDate() - 29);
  return `from=${localDateString(start)}&to=${localDateString(end)}`;
};

const validAmount = (v) => v != null && String(v).trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
const inventoryExpense = (row) => /^(feed|feeds|feed purchase|feed purchases|feed inventory|feed stock|vaccine|vaccines|vaccine purchase|vaccine purchases|vaccine inventory|vaccine stock|vaccination|vaccinations)$/.test(String(row.expense_type || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
const recordedBatchCosts = (data, id) => {
  const match = (row) => String(row.batch_id) === String(id);
  const feeds = data.feedRecords.filter(match);
  const vaccines = data.vaccinationRecords.filter(row => match(row) && String(row.status || '').toLowerCase() === 'completed');
  const expenses = data.expenses.filter(row => match(row) && !inventoryExpense(row));
  const sum = (rows, quantity, price) => rows.every(row => validAmount(row[quantity]) && (!price || validAmount(row[price])))
    ? rows.reduce((total, row) => total + Number(row[quantity]) * (price ? Number(row[price]) : 1), 0) : null;
  const feed = sum(feeds, 'quantity_kg', 'unit_price_at_usage');
  const vaccine = sum(vaccines, 'dosage', 'price_per_dose_at_usage');
  const other = sum(expenses, 'amount');
  return { feed: feeds.length ? feed : null, vaccine: vaccines.length ? vaccine : null, other, kg: feeds.length ? sum(feeds, 'quantity_kg') : null, dosage: vaccines.length ? sum(vaccines, 'dosage') : null, names: [...new Set(vaccines.map(row => row.vaccine_name).filter(Boolean))],
    total: feeds.length && vaccines.length && [feed, vaccine, other].every(v => v !== null) ? Math.round((feed + vaccine + other) * 100) / 100 : null };
};
const getAnalysisText = (value) => (typeof value === 'string' ? value.trim() : '');
const hashAnalysisInputs = (inputs) => {
  const serialized = JSON.stringify(inputs);
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < serialized.length; index += 1) {
    hash ^= BigInt(serialized.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(36);
};


export default function AnalyticsReportsScreen() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Data state
  const [batches, setBatches] = useState([]);
  const [lifetimeData, setLifetimeData] = useState(null);
  const reportRefreshRef = useRef(null);
  const [batchGrowthResult, setBatchGrowthResult] = useState({
    ownerKey: null, loading: false, available: true, batches: [], data: [], message: '',
  });
  const [batchTotalWeights, setBatchTotalWeights] = useState({});
  const [batchWeightLoading, setBatchWeightLoading] = useState(false);
  const [sales, setSales] = useState([]);
  const [soldReportBatches, setSoldReportBatches] = useState([]);
  const [feedRecords, setFeedRecords] = useState([]);
  const [vaccinationRecords, setVaccinationRecords] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [financialResult, setFinancialResult] = useState({ scopeKey: null, data: null });
  const [financialRequestState, setFinancialRequestState] = useState({
    scopeKey: null, loading: false, error: null,
  });
  const [financialRefreshKey, setFinancialRefreshKey] = useState(0);
  const [feedStock, setFeedStock] = useState([]);
  const [feedForecast, setFeedForecast] = useState(null);
  const [feedForecastError, setFeedForecastError] = useState(null);
  const [feedForecastAi, setFeedForecastAi] = useState(() => readAnalysis('feed'));
  const [feedForecastAiLoading, setFeedForecastAiLoading] = useState(false);
  const [feedForecastAiError, setFeedForecastAiError] = useState(null);
  const [expenseAiAnalysis, setExpenseAiAnalysis] = useState(() => readAnalysis('expense'));
  const [expenseAiRequest, setExpenseAiRequest] = useState(null);
  const [expenseAiLoading, setExpenseAiLoading] = useState(false);
  const [expenseAiError, setExpenseAiError] = useState(null);
  const [profitAiResult, setProfitAiResult] = useState(() => readAnalysis('profit'));
  const [profitAiLoading, setProfitAiLoading] = useState(false);
  const [profitAiError, setProfitAiError] = useState(null);
  const [pigPriceLocations, setPigPriceLocations] = useState(DEFAULT_PRICE_LOCATIONS);
  const [pigPriceReference, setPigPriceReference] = useState(null);

  const [pricePoints, setPricePoints] = useState(DEFAULT_PRICE_POINTS);
  const [selectedPriceLocation, setSelectedPriceLocation] = useState(() => (
    localStorage.getItem(`prepapig:${getUserCacheKey()}:selected-price-location`) || null
  ));

  const [pigPriceError, setPigPriceError] = useState(null);
  const [pigPriceBasisLoaded, setPigPriceBasisLoaded] = useState(false);
  const [aiAnalysis, setAiAnalysis] = useState(() => readAnalysis('price'));
  const [aiAnalysisLoading, setAiAnalysisLoading] = useState(false);
  const [aiAnalysisError, setAiAnalysisError] = useState(null);
  const [marketRefreshLoading, setMarketRefreshLoading] = useState(false);
  const [marketRefreshError, setMarketRefreshError] = useState(null);
  const [marketHistory, setMarketHistory] = useState([]);
  const [marketForecast, setMarketForecast] = useState(null);

  // Filters
  const [dateRange, setDateRange] = useState('Last 30 days');
  const [showCustomRange, setShowCustomRange] = useState(false);
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const today = localDateString(new Date());
  const validCustomRange = Boolean(customFrom && customTo && customFrom <= customTo && customTo <= today);
  const openCustomRange = () => {
    const query = new URLSearchParams(getReportDateQuery(dateRange));
    setCustomFrom(query.get('from') || today);
    setCustomTo(query.get('to') || today);
    setShowCustomRange(true);
  };
  const [selectedBatch, setSelectedBatch] = useState('All Batches');
  const [showDateDropdown, setShowDateDropdown] = useState(false);
  const [showBatchDropdown, setShowBatchDropdown] = useState(false);
  const batchDisplayNames = buildBatchDisplayNames(batches);
  const selectedBatchLabel = selectedBatch === 'All Batches'
    ? selectedBatch
    : batchDisplayNames.get(String(batches.find((batch) => batch.batch_code === selectedBatch)?.id)) || 'Batch';
  const aiAbortController = useRef(null);
  const feedAiAbortController = useRef(null);
  const expenseAiAbortController = useRef(null);
  const expenseAiLock = useRef(false);
  const profitAiAbortController = useRef(null);
  const reportAiGate = useRef({ active: false, until: 0 });


  const getDateQuery = () => getReportDateQuery(dateRange);
  const growthOwnerKey = getUserCacheKey();
  const batchGrowthHistory = batchGrowthResult.ownerKey === growthOwnerKey && batchGrowthResult.dateRange === dateRange
    ? batchGrowthResult
    : EMPTY_BATCH_GROWTH_HISTORY;
  const financialBatch = selectedBatch === 'All Batches'
    ? null
    : batches.find((row) => row.batch_code === selectedBatch);
  const financialScopeReady = selectedBatch === 'All Batches' || Boolean(financialBatch?.id);
  const financialPricePoint = pricePoints.find((point) => point.location === selectedPriceLocation);
  const financialSelectedPrice = Number(financialPricePoint?.pricePhpPerKg);
  const financialReferencePrice = Number(pigPriceReference?.pricePhpPerKg);
  const financialScope = financialScopeReady ? buildFinancialReportScope({
    apiBase: API_BASE,
    ownerKey: getUserCacheKey(),
    ...Object.fromEntries(new URLSearchParams(getDateQuery())),
    batchId: financialBatch?.id || null,
    selectedPricePerKg: financialSelectedPrice,
    referencePricePerKg: financialReferencePrice,
    priceSource: selectedPriceLocation,
  }) : null;
  const financialScopeKey = financialScope?.key || `${getUserCacheKey()}|pending:${selectedBatch}`;
  const financialRequestUrl = financialScope?.url || null;
  const financial = getFinancialDataForScope(financialResult, financialScopeKey);
  const financialRequestMatchesScope = financialRequestState.scopeKey === financialScopeKey;
  const financialLoading = Boolean(financialScope) && (
    !financialRequestMatchesScope || financialRequestState.loading
  );
  const financialError = financialScope && financialRequestMatchesScope
    ? financialRequestState.error
    : null;
  const growthSelectedBatchId = selectedBatch === 'All Batches'
    ? null
    : batches.find((batch) => batch.batch_code === selectedBatch)?.id ?? '';
  const batchGrowthChartModel = useMemo(() => buildBatchGrowthChartModel({
    history: batchGrowthHistory.data,
    batches: batchGrowthHistory.batches,
    displayNames: buildBatchDisplayNames(batches),
    selectedBatchId: growthSelectedBatchId,
  }), [batchGrowthHistory.data, batchGrowthHistory.batches, batches, growthSelectedBatchId]);

  useEffect(() => () => {
    aiAbortController.current?.abort();
    feedAiAbortController.current?.abort();
    expenseAiAbortController.current?.abort();
    profitAiAbortController.current?.abort();
  }, []);

  // ---------- Fetch report data and supporting records ----------
  const fetchAllData = async (signal) => {
    const cacheKey = `analytics:${getUserCacheKey()}:${dateRange}`;
    const cached = null; // Reports must always reflect the latest sold-batch records.
    if (cached && typeof cached === 'object') {
      setBatches(cached.batches || []);
      setFeedRecords(cached.feedRecords || []);
      setVaccinationRecords(cached.vaccinationRecords || []);
      setExpenses(cached.expenses || []);
      setFeedStock(cached.feedStock || []);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const response = await fetch(`${API_BASE}/reports/analytics?${getDateQuery()}`, {
        headers: getAuthHeaders(),
        signal,
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (!json.success) throw new Error(json.message || 'Failed to load analytics');
      const data = json.data || {};

      const [batchesResponse, salesResponse, soldResponse] = await Promise.all([
        fetch(`${API_BASE}/pigs/all?all=true`, { headers: getAuthHeaders(), signal, cache: 'no-store' }),
        fetch(`${API_BASE}/sales`, { headers: getAuthHeaders(), signal, cache: 'no-store' }),
        fetch(`${API_BASE}/reports/sold-batches`, { headers: getAuthHeaders(), signal, cache: 'no-store' }),
      ]);
      const [batchesJson, salesJson, soldJson] = await Promise.all([
        batchesResponse.json(),
        salesResponse.json(),
        soldResponse.json(),
      ]);
      if (!batchesResponse.ok || !batchesJson.success) throw new Error(batchesJson.message || 'Failed to load batches');
      if (!salesResponse.ok || !salesJson.success) throw new Error(salesJson.message || 'Failed to load sales');
      if (signal?.aborted) return;
      const recordedSaleIds = new Set((salesJson.data || [])
        .filter((sale) => Boolean(sale.batch_id))
        .map((sale) => String(sale.batch_id)));
      const latestBatches = batchesJson.data || [];
      const fallbackSoldBatches = latestBatches.filter((batch) => String(batch.status || '').trim().toLowerCase() === 'sold' || recordedSaleIds.has(String(batch.id)));
      const endpointSoldBatches = soldResponse.ok && soldJson.success ? soldJson.data || [] : [];
      const soldById = new Map([...endpointSoldBatches, ...fallbackSoldBatches].map((batch) => [String(batch.id), batch]));
      setSoldReportBatches([...soldById.values()]);
      setBatches(latestBatches);
      setSales(salesJson.data || []);
      setFeedRecords(data.feedRecords || []);
      setVaccinationRecords(data.vaccinationRecords || []);
      setExpenses(data.expenses || []);
      setFeedStock(data.feedStock || []);
      writeCache(cacheKey, {
        batches: data.batches || [],
        feedRecords: data.feedRecords || [],
        vaccinationRecords: data.vaccinationRecords || [],
        expenses: data.expenses || [],
        feedStock: data.feedStock || [],
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      setError('Failed to load some data. Please refresh.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  };

  useEffect(() => {
    if (batches.length === 0) {
      setBatchTotalWeights({});

      setBatchWeightLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setBatchWeightLoading(true);

    fetch(`${API_BASE}/reports/batch-weight-summary`, {
      headers: getAuthHeaders(),
      signal: controller.signal,
      cache: 'no-store',
    }).then(async (response) => {
      const result = await response.json();
      if (!response.ok || !result.success || !Array.isArray(result.data)) {
        throw new Error(result.message || 'Total batch weight data is unavailable.');
      }
      return result.data;
    }).then((rows) => {
      setBatchTotalWeights(Object.fromEntries(rows.map((row) => [String(row.batch_id), row.total_weight_kg])));
    }).catch((err) => {
      if (err.name === 'AbortError') return;
      setBatchTotalWeights({});
    }).finally(() => {
      if (!controller.signal.aborted) setBatchWeightLoading(false);
    });
    return () => controller.abort();
  }, [batches]);

  const fetchFeedForecast = async (signal) => {
    try {
      const batch = selectedBatch !== 'All Batches' ? batches.find((row) => row.batch_code === selectedBatch) : null;
      const batchId = batch?.batch_code || 'all';
      const response = await fetch(`${API_BASE}/feeds/forecast?source=uploaded_historical&batch_id=${encodeURIComponent(batchId)}&horizon_weeks=1`, {
        cache: 'no-store',
        headers: getAuthHeaders(),
        signal,
      });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.message || 'Feed forecast unavailable');
      if (signal?.aborted) return;
      setFeedForecast(json);
      setFeedForecastError(null);
    } catch (err) {
      if (err.name === 'AbortError' || signal?.aborted) return;
      setFeedForecast(null);
      setFeedForecastError(err.message || 'Uploaded feed forecast unavailable');
    }
  };

  const generateFeedAiAnalysis = async () => {
    const batch = selectedBatch !== 'All Batches' ? batches.find((row) => row.batch_code === selectedBatch) : null;
    const batchId = batch?.id || 'all';
    if (reportAiGate.current.active || Date.now() < reportAiGate.current.until) {
      setFeedForecastAiError('Please wait at least one minute between AI analyses.');
      return;
    }
    reportAiGate.current.active = true;
    setFeedForecastAiLoading(true);
    setFeedForecastAiError(null);
    feedAiAbortController.current?.abort();
    const controller = new AbortController();
    feedAiAbortController.current = controller;
    try {
      const response = await fetch(`${API_BASE}/feeds/forecast/ai-analysis`, {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ batch_id: batchId, horizon_weeks: 1 }),
        signal: controller.signal,
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok || !result.success) {
        const error = new Error(getAiErrorMessage(result.errorCategory, result.message));
        error.category = result.errorCategory;
        throw error;
      }
      if (result.forecast) setFeedForecast(result.forecast);
      if (result.aiAnalysis) setFeedForecastAi(retainAnalysis('feed', { ...result.aiAnalysis, _scopeKey: `${selectedBatch}:${dateRange}`, _cacheKey: hashAnalysisInputs(result.forecast || feedForecast) }));
      setFeedForecastAiError(result.aiAnalysisError ? getAiErrorMessage(result.errorCategory, result.aiAnalysisError) : null);
    } catch (err) {
      if (err.name === 'AbortError' || controller.signal.aborted) return;
      setFeedForecastAiError(getAiErrorMessage(err.category, err.message));
    } finally {
      reportAiGate.current.active = false;
      reportAiGate.current.until = Date.now() + 60_000;
      if (feedAiAbortController.current === controller) setFeedForecastAiLoading(false);
    }
  };

  // ---------- Fetch pig price basis for analysis ----------
  const fetchPigPriceBasis = async (signal) => {
    aiAbortController.current?.abort();
    const cacheKey = `pig-price-basis-v3:${getUserCacheKey()}`;
    // Render the last successful price basis immediately, then refresh it in the background.
    // The live request below still runs on every mount/date-range refresh.
    const cached = readCache(cacheKey, Number.POSITIVE_INFINITY);
    const hasCachedBasis = Boolean(cached && typeof cached === 'object');

    if (hasCachedBasis) {
      setPigPriceBasisLoaded(true);
      setPigPriceLocations(cached.priceSourceLocations || DEFAULT_PRICE_LOCATIONS);
      setPigPriceReference(cached.data || null);
      setPricePoints(availablePricePoints(cached.pricePoints));

      setPigPriceError(null);
    }

    try {
      const response = await fetch(`${API_BASE}/market-prices/pigs`, { signal, cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (!json.success) throw new Error(json.message || 'Pig price unavailable');
      const nextBasis = {
        priceSourceLocations: json.priceSourceLocations || [],
        data: json.data || null,
        pricePoints: availablePricePoints(json.pricePoints),

      };
      setPigPriceLocations(nextBasis.priceSourceLocations);
      setPigPriceReference(nextBasis.data);
      setPricePoints(nextBasis.pricePoints);
      setAiAnalysis((current) => current ? { ...current, _stale: true } : current);
      setPigPriceBasisLoaded(true);

      setPigPriceError(null);
      writeCache(cacheKey, nextBasis);
    } catch (err) {
      if (err.name === 'AbortError') return;
      console.error('Error loading pig price basis:', err);
      if (!hasCachedBasis) {
        setPigPriceLocations(DEFAULT_PRICE_LOCATIONS);
        setPigPriceReference(null);
        setPricePoints(DEFAULT_PRICE_POINTS);

      }
      setPigPriceBasisLoaded(true);
      setPigPriceError(hasCachedBasis ? 'Using cached prices; live refresh unavailable' : 'Price sources unavailable');
    }
  };

  const requestAiPriceAnalysis = async (locations = pigPriceLocations, { bypassCache = false } = {}) => {
    if (!Array.isArray(locations) || locations.length < 3) return;

    const cacheKey = `price-ai-analysis-v8:${getUserCacheKey()}:${hashAnalysisInputs({ locations, pricePoints, pigPriceReference })}`;
    const cachedAnalysis = readAnalysis('price');
    const hasCachedPriceAnalysis = Boolean(cachedAnalysis);
    if (cachedAnalysis?._cacheKey === cacheKey && !bypassCache) {
      setAiAnalysis({ ...cachedAnalysis, _cacheKey: cacheKey, _cached: true, _stale: false });
      // Retain analysis without replacing current source prices.
      setAiAnalysisError(null);
      return;
    }

    aiAbortController.current?.abort();
    const controller = new AbortController();
    aiAbortController.current = controller;
    setAiAnalysisLoading(true);
    setAiAnalysisError(null);
    try {
      const response = await fetch(`${API_BASE}/market-prices/pigs/ai-analysis`, {
        method: 'POST',
        headers: {
          ...getAuthHeaders(),
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
        body: JSON.stringify({ locations }),
        signal: controller.signal,
      });
      const json = await response.json();
      if (!isCurrentAiRequest(controller, aiAbortController.current)) return;
      if (!response.ok || !json.success) {
        const requestId = response.headers.get('x-request-id') || json.requestId || 'unavailable';
        console.error('Pig-price AI request failed', { status: response.status, requestId, message: json.message });
        const error = new Error(getAiErrorMessage(json.errorCategory, json.message));
        error.category = json.errorCategory;
        throw error;
      }
      if (json.available === false) {
        setAiAnalysis((current) => {
          const lastKnown = current || (cachedAnalysis ? { ...cachedAnalysis, _cacheKey: cacheKey, _cached: true } : null);
          return lastKnown ? { ...lastKnown, _stale: true, _refreshFailed: true } : null;
        });
        setAiAnalysisError(json.message || 'No verified official price records are available for analysis.');
        // Keep independently sourced price basis.
        return;
      }
      const result = { ...json, _cacheKey: cacheKey, _cached: false, _stale: false, _refreshFailed: false };
      setAiAnalysis(retainAnalysis('price', result));
      setAiAnalysisError(json.cacheMetadata?.error
        ? getAiErrorMessage(json.cacheMetadata.error.category, json.cacheMetadata.error.message)
        : null);
      // AI output must not replace authoritative price observations.

    } catch (err) {
      if (err.name === 'AbortError' || !isCurrentAiRequest(controller, aiAbortController.current)) return;
      if (hasCachedPriceAnalysis) {
        setAiAnalysis((current) => {
          const lastKnown = current || { ...cachedAnalysis, _cacheKey: cacheKey, _cached: true };
          return { ...lastKnown, _stale: true, _refreshFailed: true };
        });
        setAiAnalysisError(`Showing the last successful analysis. ${getAiErrorMessage(err.category, err.message)}`);
        return;
      }
      setAiAnalysisError(getAiErrorMessage(err.category, err.message));
    } finally {
      if (aiAbortController.current === controller) setAiAnalysisLoading(false);
    }
  };

  const fetchMarketHistory = async (locations = pigPriceLocations) => {
    try {
      const response = await fetch(`${API_BASE}/market-prices/history?locations=${encodeURIComponent(locations.join(','))}`, {
        headers: getAuthHeaders(),
      });
      if (!response.ok) return;
      const json = await response.json();
      setMarketHistory(json.rows || []);
      const forecastResponse = await fetch(`${API_BASE}/market-prices/forecast?locations=${encodeURIComponent(locations.join(','))}&horizon_weeks=4`, {
        headers: getAuthHeaders(),
      });
      if (forecastResponse.ok) {
        const forecastJson = await forecastResponse.json();
        setMarketForecast(forecastJson);
      }
    } catch (err) {
      console.warn('Market price history unavailable:', err.message);
    }
  };

  const refreshMarketPrices = async () => {
    aiAbortController.current?.abort();
    setMarketRefreshLoading(true);
    setMarketRefreshError(null);
    try {
      const response = await fetch(`${API_BASE}/market-prices/refresh`, {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ locations: pigPriceLocations }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.message || 'Market price refresh failed');
      const retainedReferencePoints = pricePoints.filter((point) => (
        point.sourceType === 'official_statistic'
        || point.verificationStatus === 'user-provided-screenshot'
      ));
      setPricePoints(availablePricePoints([
        ...(json.pricePoints || []).filter((point) => !retainedReferencePoints.some((reference) => reference.location === point.location)),
        ...retainedReferencePoints,
      ]));
      setAiAnalysis((current) => current ? { ...current, _stale: true } : current);
      await fetchMarketHistory(pigPriceLocations);
    } catch (err) {
      setMarketRefreshError(err.message || 'Market price refresh failed');
    } finally {
      setMarketRefreshLoading(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    reportRefreshRef.current = controller;
    void fetchAllData(controller.signal).finally(() => { if (reportRefreshRef.current === controller) reportRefreshRef.current = null; });
    fetchPigPriceBasis(controller.signal);
    void fetchMarketHistory();
    return () => controller.abort();
  }, [dateRange]);

  useEffect(() => {
    const controller = new AbortController();
    const growthDateQuery = getReportDateQuery(dateRange);
    fetch(`${API_BASE}/reports/batch-growth-history?${growthDateQuery}`, {
      headers: getAuthHeaders(),
      signal: controller.signal,
      cache: 'no-store',
    }).then(async (response) => {
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error('Batch growth history could not be loaded.');
      return result;
    }).then((result) => {
      if (controller.signal.aborted) return;
      setBatchGrowthResult({
        ownerKey: growthOwnerKey,
        dateRange,
        loading: false,
        available: result.available !== false,
        batches: Array.isArray(result.batches) ? result.batches : [],
        data: Array.isArray(result.data) ? result.data : [],
        message: result.message || '',
      });
    }).catch((requestError) => {
      if (requestError.name === 'AbortError' || controller.signal.aborted) return;
      setBatchGrowthResult({
        ownerKey: growthOwnerKey,
        dateRange,
        loading: false,
        available: false,
        batches: [],
        data: [],
        message: 'Batch growth history could not be loaded. Please try again later.',
      });
    });
    return () => controller.abort();
  }, [growthOwnerKey, dateRange]);

  useEffect(() => subscribeToFinancialDataChanges(() => {
    setFinancialRefreshKey((current) => current + 1);
  }), []);

  useEffect(() => {
    let lastRefresh = Date.now();
    let disposed = false;
    let ownedController;
    let timeout;
    const refreshReportsWhenVisible = () => {
      if (document.visibilityState !== 'visible' || reportRefreshRef.current || Date.now() - lastRefresh < 30000) return;
      lastRefresh = Date.now();
      const controller = new AbortController();
      ownedController = controller;
      reportRefreshRef.current = controller;
      timeout = window.setTimeout(() => controller.abort(), 15000);
      void fetchAllData(controller.signal).finally(() => {
        window.clearTimeout(timeout);
        if (reportRefreshRef.current === controller) reportRefreshRef.current = null;
        if (!disposed && controller.signal.aborted) setLoading(false);
      });
    };
    document.addEventListener('visibilitychange', refreshReportsWhenVisible);
    window.addEventListener('focus', refreshReportsWhenVisible);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', refreshReportsWhenVisible);
      window.removeEventListener('focus', refreshReportsWhenVisible);
      window.clearTimeout(timeout);
      ownedController?.abort();
      if (reportRefreshRef.current === ownedController) reportRefreshRef.current = null;
    };
  }, [dateRange]);

  useEffect(() => {
    const controller = new AbortController();
    setLifetimeData(null);
    fetch(`${API_BASE}/reports/analytics?from=1900-01-01&to=${localDateString(new Date())}`, { headers: getAuthHeaders(), signal: controller.signal, cache: 'no-store' })
      .then(async response => { const json = await response.json(); if (!response.ok || !json.success || !['feedRecords','vaccinationRecords','expenses'].every(key => Array.isArray(json.data?.[key]))) throw new Error('Lifetime costs unavailable'); return json.data; })
      .then(data => { if (!controller.signal.aborted) setLifetimeData(data); })
      .catch(() => { if (!controller.signal.aborted) setLifetimeData(null); });
    return () => controller.abort();
  }, [growthOwnerKey, batches, financialRefreshKey]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchFeedForecast(controller.signal);
    return () => controller.abort();
  }, [selectedBatch, batches]);


  useEffect(() => {
    if (!financialScopeReady || !financialRequestUrl) return undefined;

    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        setFinancialRequestState({
          scopeKey: financialScopeKey,
          loading: true,
          error: null,
        });
      }
    });
    requestFinancialReport({
      scopeKey: financialScopeKey,
      url: financialRequestUrl,
      headers: getAuthHeaders(),
      signal: controller.signal,
    }).then((data) => {
      if (controller.signal.aborted) return;
      setFinancialResult({ scopeKey: financialScopeKey, data });
      setFinancialRequestState({
        scopeKey: financialScopeKey,
        loading: false,
        error: data.salesAvailable === false
          ? 'Recorded sales are unavailable because the harvest sales ledger is not accessible. Apply the financial migrations in Supabase SQL Editor.'
          : null,
      });
    }).catch((err) => {
      if (err.name !== 'AbortError' && !controller.signal.aborted) {
        setFinancialRequestState({
          scopeKey: financialScopeKey,
          loading: false,
          error: err.message || 'Recorded financial results unavailable. Please refresh.',
        });
      }
    }).finally(() => {
      if (!controller.signal.aborted) {
        setFinancialRequestState((current) => current.scopeKey === financialScopeKey
          ? { ...current, loading: false }
          : current);
      }
    });
    return () => controller.abort();
  }, [financialScopeKey, financialRequestUrl, financialScopeReady, financialRefreshKey]);

  useEffect(() => {
    if (!pigPriceBasisLoaded) return;
    if (pricePoints.length === 0) {
      setSelectedPriceLocation(null);
      localStorage.removeItem(`prepapig:${getUserCacheKey()}:selected-price-location`);
      localStorage.removeItem(`prepapig:${getUserCacheKey()}:selected-price-per-kg`);
      return;
    }
    if (pricePoints.length > 0 && !pricePoints.some((point) => point.location === selectedPriceLocation)) {
      setSelectedPriceLocation(pricePoints[0].location);
    }
  }, [pigPriceBasisLoaded, pricePoints, selectedPriceLocation]);

  useEffect(() => {
    const selectedPoint = pricePoints.find((point) => point.location === selectedPriceLocation);
    if (!selectedPoint) return;
    localStorage.setItem(`prepapig:${getUserCacheKey()}:selected-price-location`, selectedPoint.location);
    localStorage.setItem(`prepapig:${getUserCacheKey()}:selected-price-per-kg`, String(selectedPoint.pricePhpPerKg));
    window.dispatchEvent(new CustomEvent('prepapig:price-selection-changed', {
      detail: {
        location: selectedPoint.location,
        pricePerKg: Number(selectedPoint.pricePhpPerKg),
      },
    }));
  }, [pricePoints, selectedPriceLocation]);

  useEffect(() => () => aiAbortController.current?.abort(), []);

  // ---------- Filter data by selected batch ----------
  const filterByBatch = (data, batchIdField) => {
    if (selectedBatch === 'All Batches') return data;
    const batch = batches.find((b) => b.batch_code === selectedBatch);
    if (!batch) return data;
    return data.filter((item) => item[batchIdField] === batch.id);
  };

  const filteredFeedRecords = useMemo(
    () => filterByBatch(feedRecords, 'batch_id'),
    [feedRecords, batches, selectedBatch]
  );
  const filteredVaccinationRecords = useMemo(
    () => filterByBatch(vaccinationRecords, 'batch_id'),
    [vaccinationRecords, batches, selectedBatch]
  );
  const filteredExpenses = useMemo(
    () => filterByBatch(expenses, 'batch_id'),
    [expenses, batches, selectedBatch]
  );

  // Backend-owned, persisted report values; the client only formats them for display.
  const financialSummary = financial?.financialSummary || null;
  const lifetimeCosts = useMemo(() => {
    const active = batches.filter(b => String(b.status || '').trim().toLowerCase() === 'active' && (selectedBatch === 'All Batches' || b.batch_code === selectedBatch));
    if (!lifetimeData || !active.length) return null;
    const costs = active.map(b => recordedBatchCosts(lifetimeData, b.id).total);
    return costs.every(v => v !== null) ? costs.reduce((a,b) => a+b, 0) : null;
  }, [lifetimeData, batches, selectedBatch]);
  const lifetimeNet = lifetimeCosts !== null && financialSummary?.standingValueAvailable && validAmount(financialSummary.standingValue) ? financialSummary.standingValue - lifetimeCosts : null;
  const selectedPricePoint = pricePoints.find((point) => point.location === selectedPriceLocation);
  const selectedPrice = Number(selectedPricePoint?.pricePhpPerKg);
  const referencePrice = Number(pigPriceReference?.pricePhpPerKg);

  // ---------- Computed data for charts ----------

  // Feed consumption (from filtered feed records)
  const getFeedConsumptionData = () => {
    const grouped = {};
    filteredFeedRecords.forEach((r) => {
      const date = r.feeding_date;
      if (!date) return;
      if (!grouped[date]) grouped[date] = 0;
      grouped[date] += Number(r.quantity_kg);
    });
    const sorted = Object.keys(grouped).sort();
    return sorted.map((date) => ({
      date: new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      actual: Math.round(grouped[date] * 10) / 10,
    }));
  };

  // 4. Expense ledger breakdown; feed and vaccine usage costs stay separate.
  const getExpenseBreakdown = (expenseRows = filteredExpenses) => {
    const breakdown = {};
    expenseRows.forEach((e) => {
      const type = e.expense_type || 'Other';
      if (!breakdown[type]) breakdown[type] = 0;
      breakdown[type] += Number(e.amount);
    });
    const total = Object.values(breakdown).reduce((a, b) => a + b, 0);
    return Object.keys(breakdown).map((name) => {
      const category = String(name || '').trim().toLowerCase();
      const color = category.includes('feed')
        ? '#10B981'
        : category.includes('vaccin') ? '#3B82F6' : '#F59E0B';
      return {
        name,
        value: Math.round(breakdown[name] * 100) / 100,
        color,
      };
    });
  };

  // 5. Vaccination summary
  const getVaccinationSummary = () => {
    const totalDoses = filteredVaccinationRecords.reduce(
      (sum, r) => sum + (Number(r.dosage) || 0),
      0
    );
    const completed = filteredVaccinationRecords.filter(
      (r) => r.status?.toLowerCase() === 'completed'
    ).length;
    const scheduled = filteredVaccinationRecords.filter(
      (r) => r.status?.toLowerCase() === 'scheduled'
    ).length;
    return { totalDoses, completed, scheduled };
  };

  // 6. Total feed stock
  const totalFeedStock = useMemo(
    () => feedStock.reduce((sum, s) => sum + (s.stock_quantity || 0), 0),
    [feedStock]
  );
  const feedHistoryLabel = feedForecast?.dataType === 'uploaded_historical_feed_usage' ? 'Synthetic history' : 'Recorded';
  const feedConsumptionData = useMemo(() => {
    if (!feedForecast) return getFeedConsumptionData();
    const historical = (feedForecast.history || []).map((row) => ({
      date: new Date(`${row.date}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      actual: row.quantityKg,
      period: feedHistoryLabel,
    }));
    const forecast = (feedForecast.forecast || []).map((row) => ({
      date: new Date(`${row.date}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      forecast: row.predictedKg,
      lower: row.lowerKg,
      upper: row.upperKg,
      errorRange: [Math.max(0, row.upperKg - row.predictedKg), Math.max(0, row.predictedKg - row.lowerKg)],
      period: 'Forecast',
    }));
    if (historical.length && forecast.length) {
      const lastIndex = historical.length - 1;
      historical[lastIndex] = { ...historical[lastIndex], forecast: historical[lastIndex].actual, forecastAnchor: true };
    }
    return [...historical, ...forecast];
  }, [filteredFeedRecords, feedForecast, feedHistoryLabel]);
  const forecastStartDate = feedConsumptionData.find((point) => point.period === 'Forecast')?.date;
  const feedForecastMetrics = feedForecast?.calculatedMetrics?.[0] || null;
  const feedStockSnapshot = feedForecast?.feedStockSnapshot || null;
  const profitTrend = financial?.monthly || [];
  const expenseBreakdown = useMemo(() => {
    const expenseRows = Array.isArray(financial?.expenseBreakdown)
      ? financial.expenseBreakdown.map((row) => ({ expense_type: row.expense_type, amount: row.amount }))
      : filteredExpenses;
    return getExpenseBreakdown(expenseRows);
  }, [financial, filteredExpenses]);
  const vaccinationSummary = useMemo(() => getVaccinationSummary(), [filteredVaccinationRecords]);
  useEffect(() => {
    const selectedBatchRow = selectedBatch === 'All Batches'
      ? null
      : batches.find((row) => row.batch_code === selectedBatch);
    const scopeKey = `${dateRange}:${selectedBatch}`;
    if (selectedBatch !== 'All Batches' && !selectedBatchRow) {
      setExpenseAiRequest(null);


      return undefined;
    }

    const recordCount = Number.isSafeInteger(financial?.expenseCount)
      ? financial.expenseCount
      : filteredExpenses.length;
    if (recordCount === 0 || expenseBreakdown.length === 0) {
      setExpenseAiRequest(null);


      return undefined;
    }

    const query = new URLSearchParams(getReportDateQuery(dateRange));
    const requestBody = { from: query.get('from'), to: query.get('to') };
    if (selectedBatchRow?.id) requestBody.batch_id = selectedBatchRow.id;
    const sourceRecords = Array.isArray(financial?.expenseRecords) ? financial.expenseRecords : filteredExpenses;
    const cacheKey = `expense-ai-analysis-v7:${getUserCacheKey()}:${hashAnalysisInputs({
      request: requestBody,
      expenses: sourceRecords.map(({ id, expense_type, amount, expense_date }) => ({ id, expense_type, amount, expense_date })),
    })}`;
    const nextRequest = { body: requestBody, cacheKey, scopeKey };
    setExpenseAiRequest(nextRequest);
    return undefined;
  }, [financial, filteredExpenses, expenseBreakdown, dateRange, selectedBatch, batches]);

  const generateExpenseAiAnalysis = async () => {
    const request = expenseAiRequest;
    if (!request || expenseAiLock.current) return;
    expenseAiLock.current = true;
    setExpenseAiLoading(true);
    setExpenseAiError(null);
    expenseAiAbortController.current?.abort();
    const controller = new AbortController();
    expenseAiAbortController.current = controller;
    try {
      const response = await fetch(`${API_BASE}/expenses/ai-analysis`, {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(request.body),
        signal: controller.signal,
      });
      const json = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok || !json.success) {
        const error = new Error(getAiErrorMessage(json.errorCategory, json.message));
        error.category = json.errorCategory;
        throw error;
      }
      if (json.available === false) {
        setExpenseAiError(json.message || "No new expense analysis available.");
        return;
      }
      const result = { ...json, _cacheKey: request.cacheKey, _scopeKey: request.scopeKey, _cached: false, _stale: false };
      if (getAnalysisText(result.analysis)) setExpenseAiAnalysis(retainAnalysis('expense', result));
      setExpenseAiError(json.cacheMetadata?.error
        ? getAiErrorMessage(json.cacheMetadata.error.category, json.cacheMetadata.error.message)
        : null);

    } catch (err) {
      if (err.name === 'AbortError' || controller.signal.aborted) return;
      setExpenseAiError(getAiErrorMessage(err.category, err.message));
    } finally {
      if (expenseAiAbortController.current === controller) setExpenseAiLoading(false);
      expenseAiLock.current = false;
    }
  };

  const currentProfitKey = profitAiResult ? (() => {
    const selectedBatchRow = selectedBatch === 'All Batches'
      ? null
      : batches.find((row) => row.batch_code === selectedBatch);
    const query = new URLSearchParams(getDateQuery());
    if (selectedBatchRow?.id) query.set('batch_id', selectedBatchRow.id);
    const from = query.get('from');
    const to = query.get('to');
    const selectedPriceForAnalysis = Number(selectedPrice) > 0 ? Number(selectedPrice) : null;
    const referencePriceForAnalysis = Number(referencePrice) > 0 ? Number(referencePrice) : null;
    const priceSourceForAnalysis = selectedPriceForAnalysis
      ? selectedPriceLocation
      : referencePriceForAnalysis
        ? 'Batangas provincial farmgate reference'
        : null;
    return `profit-ai-analysis-v6:${getUserCacheKey()}:${hashAnalysisInputs({
      request: {
        from,
        to,
        batch_id: selectedBatchRow?.id || null,
        selected_price_per_kg: selectedPriceForAnalysis,
        reference_price_per_kg: referencePriceForAnalysis,
        price_source: priceSourceForAnalysis,
      },
      batches,
      batchTotalWeights,
      expenses: filteredExpenses,
      feedRecords: filteredFeedRecords,
      vaccinationRecords: filteredVaccinationRecords,
      financial,
    })}`;
  })() : null;

  const generateProfitAiAnalysis = async () => {
    const selectedBatchRow = selectedBatch === 'All Batches' ? null : batches.find((row) => row.batch_code === selectedBatch);
    if (selectedBatch !== 'All Batches' && !selectedBatchRow) return;
    const query = new URLSearchParams(getDateQuery());
    if (selectedBatchRow?.id) query.set('batch_id', selectedBatchRow.id);
    const from = query.get('from');
    const to = query.get('to');
    const selectedPriceForAnalysis = Number(selectedPrice) > 0 ? Number(selectedPrice) : null;
    const referencePriceForAnalysis = Number(referencePrice) > 0 ? Number(referencePrice) : null;
    const priceSourceForAnalysis = selectedPriceForAnalysis ? selectedPriceLocation : referencePriceForAnalysis ? 'Batangas provincial farmgate reference' : null;
    const requestBody = {
      from,
      to,
      batch_id: selectedBatchRow?.id || null,
      selected_price_per_kg: selectedPriceForAnalysis,
      reference_price_per_kg: referencePriceForAnalysis,
      price_source: priceSourceForAnalysis,
    };
    const cacheKey = `profit-ai-analysis-v6:${getUserCacheKey()}:${hashAnalysisInputs({ request: requestBody, batches, batchTotalWeights, expenses: filteredExpenses, feedRecords: filteredFeedRecords, vaccinationRecords: filteredVaccinationRecords, financial })}`;
    if (reportAiGate.current.active || Date.now() < reportAiGate.current.until) {
      setProfitAiError('Please wait at least one minute between AI analyses.');
      return;
    }
    reportAiGate.current.active = true;
    setProfitAiLoading(true);
    setProfitAiError(null);
    profitAiAbortController.current?.abort();
    const controller = new AbortController();
    profitAiAbortController.current = controller;
    let responseMetadata = { httpStatus: null, requestId: null };
    try {
      const response = await fetch(`${API_BASE}/reports/ai-profit-analysis`, {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
      responseMetadata = {
        httpStatus: response.status,
        requestId: response.headers.get('x-request-id') || response.headers.get('x-correlation-id') || null,
      };
      let result;
      try {
        result = await response.json();
      } catch {
        throw new Error(`Backend returned a non-JSON response (HTTP ${response.status})`);
      }
      if (controller.signal.aborted) return;
      if (!response.ok || !result.success) {
        const error = new Error(getAiErrorMessage(result.errorCategory, result.message));
        error.category = result.errorCategory;
        throw error;
      }
      if (result.aiAnalysis && result.available !== false) setProfitAiResult(retainAnalysis('profit', { ...result, _cacheKey: cacheKey }));
      setProfitAiError(result.aiAnalysisError
        ? getAiErrorMessage(result.aiAnalysisErrorCategory, result.aiAnalysisError)
        : null);

    } catch (requestError) {
      if (requestError.name === 'AbortError' || controller.signal.aborted) return;
      console.error('[profit-ai] request failed', {
        httpStatus: responseMetadata.httpStatus,
        requestId: responseMetadata.requestId,
        category: requestError.category || null,
        errorName: requestError.name || 'Error',
      });
      setProfitAiError(getAiErrorMessage(requestError.category, requestError.message));
    } finally {
      reportAiGate.current.active = false;
      reportAiGate.current.until = Date.now() + 60_000;
      if (profitAiAbortController.current === controller) setProfitAiLoading(false);
    }
  };

  const pricingActionSuggestion = getAnalysisText(aiAnalysis?.suggestion)
    || 'Before selling, compare a current local buyer offer with the dated official benchmarks and confirm the liveweight basis, location, and price date.';
  const livePricePoints = useMemo(
    () => pricePoints.filter((point) => point.pricePhpPerKg != null && Number.isFinite(Number(point.pricePhpPerKg)) && Number(point.pricePhpPerKg) > 0),
    [pricePoints]
  );
  const officialPricePoints = useMemo(
    () => livePricePoints.filter((point) => point.sourceType === 'official_statistic'),
    [livePricePoints]
  );
  const batangasBenchmark = officialPricePoints.find((point) => point.province === 'Batangas');
  const caviteBenchmark = officialPricePoints.find((point) => point.province === 'Cavite');
  const provinceComparison = useMemo(() => {
    if (!batangasBenchmark || !caviteBenchmark || batangasBenchmark.period !== caviteBenchmark.period) return null;
    const difference = Number(caviteBenchmark.pricePhpPerKg) - Number(batangasBenchmark.pricePhpPerKg);
    const percent = Math.abs(difference / Number(batangasBenchmark.pricePhpPerKg)) * 100;
    const relationship = Math.abs(difference) < 0.005
      ? 'matches'
      : `${formatPricePerKg(Math.abs(difference))} (${percent.toFixed(1)}%) ${difference > 0 ? 'above' : 'below'}`;
    return `For ${batangasBenchmark.period}, the PSA Cavite province average (${formatPricePerKg(caviteBenchmark.pricePhpPerKg)}/kg) ${relationship} the Batangas average (${formatPricePerKg(batangasBenchmark.pricePhpPerKg)}/kg). This compares province-level averages, not municipality buyer offers.`;
  }, [batangasBenchmark, caviteBenchmark]);
  const calacaPriceReference = livePricePoints.find((point) => point.location === 'Calaca');
  const marketPriceObservations = useMemo(() => availablePricePoints(pricePoints), [pricePoints]);
  const otherLocalPricePoints = livePricePoints.filter((point) => point.sourceKind === 'web_search');
  const priceAnalytics = useMemo(() => ({
    descriptive: getAnalysisText(aiAnalysis?.analytics?.descriptive) || (marketPriceObservations.length
      ? marketPriceObservations.map((point) => {
        const hasRange = point.priceMinPhpPerKg != null && point.priceMaxPhpPerKg != null
          && Number(point.priceMinPhpPerKg) !== Number(point.priceMaxPhpPerKg);
        const value = hasRange
          ? `${formatPricePerKg(point.priceMinPhpPerKg)}–${formatPricePerKg(point.priceMaxPhpPerKg)}`
          : formatPricePerKg(point.pricePhpPerKg);
        return `${point.location}: ${value} per kg (${point.period || 'date unavailable'}).`;
      }).join(' ')
      : 'No dated price observations are currently available.'),
    diagnostic: getAnalysisText(aiAnalysis?.analytics?.diagnostic) || (marketPriceObservations.length ? [
      officialPricePoints.length ? 'Provincial prices are monthly averages, not municipality-specific buyer offers.' : null,
      provinceComparison,
      calacaPriceReference ? 'The Calaca value comes from a dated user-provided reference and is not independently verified.' : null,
      otherLocalPricePoints.length
        ? `${otherLocalPricePoints.length} local search result(s) include a price; confirm their dates and public evidence before comparing.`
        : null,
    ].filter(Boolean).join(' ') : 'No sourced price observations are available to compare; confirm a current offer directly with a local buyer.'),
    prescriptive: getAnalysisText(aiAnalysis?.analytics?.prescriptive) || getAnalysisText(aiAnalysis?.suggestion) || (calacaPriceReference
      ? 'Treat the Calaca reference as a dated lead, not a guaranteed offer. Request current written quotes from local buyers, then confirm the date, liveweight basis, pig grade, weighing method, and any deductions before choosing a price.'
      : pricingActionSuggestion),
  }), [aiAnalysis, livePricePoints, marketPriceObservations, provinceComparison, calacaPriceReference, otherLocalPricePoints, pricingActionSuggestion]);
  const priceUpdatedLabel = aiAnalysis?.generatedAt
    ? `updated ${new Date(aiAnalysis.generatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : 'using dated source references';

  const handleDownloadReport = (reportName) => {
    const content = [
      `Report: ${reportName}`,
      `Generated: ${new Date().toLocaleString()}`,
      `Date range: ${dateRange}`,
      `Batch: ${selectedBatch}`,
      '',
      `Actual recorded sales: ${financial ? financial.actualRevenue : 'Unavailable'}`,
      `Recorded expense outflows: ${financial ? financial.recordedExpenses : 'Unavailable'}`,
      `Recorded ledger balance (sales less recorded expense outflows; not full profit): ${financial ? financial.recordedProfit : 'Unavailable'}`,
      'Basis: Sales minus all recorded expense outflows by transaction date; unrecorded lifecycle costs excluded.',
      'Month,Recorded sales,Recorded expense outflows,Recorded ledger balance',
      ...(financial?.monthly || []).map((row) => [row.month, row.revenue, row.expenses, row.profit].map(csvCell).join(',')),
      '',
      'Pig Growth Trend',
      ...buildBatchGrowthCsvRows(batchGrowthChartModel).map((row) => row.map(csvCell).join(',')),
    ].join('\n');
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${reportName.replace(/\s/g, '_')}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(link.href);
  };

  const handleDownloadProfitReport = async (batchCode = selectedBatch) => {
    try {
      const XLSXModule = await import('xlsx-js-style');
      const XLSX = XLSXModule.default || XLSXModule;
      const response = await fetch(`${API_BASE}/reports/analytics?from=1900-01-01&to=2999-12-31`, {
        headers: getAuthHeaders(),
        cache: 'no-store',
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'Unable to load report data');

      const reportData = result.data || {};
      const batchesResponse = await fetch(`${API_BASE}/pigs/all?all=true`, { headers: getAuthHeaders(), cache: 'no-store' });
      const batchesJson = await batchesResponse.json();
      if (!batchesResponse.ok || !batchesJson.success) throw new Error(batchesJson.message || 'Unable to load batch records');
      const allReportBatches = batchesJson.data || reportData.batches || [];
      const salesResponse = await fetch(`${API_BASE}/sales`, {
        headers: getAuthHeaders(),
        cache: 'no-store',
      });
      const salesResult = await salesResponse.json();
      if (!salesResponse.ok || !salesResult.success) throw new Error(salesResult.message || 'Unable to load sale data');
      const salesByBatch = new Map((salesResult.data || [])
        .filter((sale) => sale.sale_date && sale.revenue !== null && sale.revenue !== undefined)
        .map((sale) => [String(sale.batch_id), sale]));
      const soldBatches = allReportBatches.filter((batch) => String(batch.status || '').trim().toLowerCase() === 'sold' || salesByBatch.has(String(batch.id)));
      const reportBatches = batchCode === 'All Batches'
        ? soldBatches
        : soldBatches.filter((batch) => String(batch.batch_code) === String(batchCode));
      if (reportBatches.length === 0) {
        throw new Error(batchCode === 'All Batches'
          ? 'No sold batch is available for the profit report.'
          : 'The selected batch is not marked as sold.');
      }
      const displayNames = buildBatchDisplayNames(allReportBatches);
      const reportBatchName = (batch) => {
        const code = String(batch?.batch_code || '').trim();
        if (/^batch-\d+$/i.test(code)) return `Batch-${code.split('-')[1].padStart(2, '0')}`;
        return displayNames.get(String(batch?.id)) || 'Batch-XX';
      };
      const pigsByBatch = await Promise.all(reportBatches.map(async (batch) => {
        const pigResponse = await fetch(`${API_BASE}/pigs/batch/${batch.id}/pigs`, { headers: getAuthHeaders(), cache: 'no-store' });
        const pigResult = await pigResponse.json();
        return [batch.id, pigResponse.ok && pigResult.success ? pigResult.data || [] : []];
      }));
      const pigMap = new Map(pigsByBatch);
      if (!['feedRecords','vaccinationRecords','expenses'].every(key => Array.isArray(reportData[key]))) throw new Error('Incomplete report data');
      const headers = ['Batch Name', 'Pig ID', 'Breed', 'Sale Date', 'Final Weight (kg)', 'Sale Price per kg', 'Sales Revenue', 'Feed Consumed (bags)', 'Feed Cost', 'Vaccine Name', 'Vaccine Dosage', 'Vaccine Cost', 'Other Recorded Expenses', 'Total Cost', 'Recorded Revenue Less Costs', 'Margin'];
      const rows = [['PrepAPig Farm Profit Report'], ['Batch-level costs and recorded sales only; blank costs or profit indicate incomplete records. Unallocated farm expenses excluded.'], headers];
      const batchRows = [];
      reportBatches.forEach(batch => {
        const pigs = pigMap.get(batch.id) || [];
        const costs = recordedBatchCosts(reportData, batch.id);
        const salesRows = (salesResult.data || []).filter(sale => String(sale.batch_id) === String(batch.id) && sale.sale_date);
        const sumSales = key => salesRows.length && salesRows.every(row => validAmount(row[key])) ? salesRows.reduce((sum,row) => sum + Number(row[key]),0) : null;
        const revenue = sumSales('revenue');
        const weight = sumSales('total_weight_kg');
        const profit = revenue !== null && costs.total !== null ? revenue - costs.total : null;
        pigs.forEach(pig => rows.push([reportBatchName(batch), pig.pig_identifier || '', batch.breed || '', '', '', '', '', '', '', '', '', '', '', '', '', '']));
        const row = [reportBatchName(batch), 'BATCH TOTAL', batch.breed || '', salesRows.length === 1 ? salesRows[0].sale_date : '', weight ?? '', weight > 0 && revenue !== null ? revenue / weight : '', revenue ?? '', costs.kg === null ? '' : costs.kg / 50, costs.feed ?? '', costs.names.join(', '), costs.dosage ?? '', costs.vaccine ?? '', costs.other ?? '', costs.total ?? '', profit ?? '', profit !== null && revenue > 0 ? profit / revenue : ''];
        if (costs.total === null) row[1] = 'BATCH TOTAL — incomplete costs';
        rows.push(row); batchRows.push(row);
      });
      const totalRow = ['TOTALS', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''];
      [4,6,7,8,10,11,12,13,14].forEach(index => {
        if (batchRows.every(row => typeof row[index] === 'number')) totalRow[index] = batchRows.reduce((sum,row) => sum + row[index],0);
      });
      if (typeof totalRow[14] === 'number' && totalRow[6] > 0) totalRow[15] = totalRow[14] / totalRow[6];
      rows.push(totalRow);

      const sheet = XLSX.utils.aoa_to_sheet(rows);
      sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: headers.length - 1 } }];
      sheet['A1'] = { v: 'PrepAPig Farm Profit Report', t: 's' };
      sheet['!freeze'] = { xSplit: 0, ySplit: 3 };
      sheet['!autofilter'] = { ref: `A3:P${rows.length}` };
      sheet['!cols'] = [18, 18, 16, 12, 16, 16, 16, 18, 16, 24, 16, 16, 20, 16, 16, 14].map((wch) => ({ wch }));
      const border = { top: { style: 'thin', color: { rgb: 'B7B7B7' } }, bottom: { style: 'thin', color: { rgb: 'B7B7B7' } }, left: { style: 'thin', color: { rgb: 'B7B7B7' } }, right: { style: 'thin', color: { rgb: 'B7B7B7' } } };
      for (let row = 0; row < rows.length; row += 1) {
        for (let col = 0; col < headers.length; col += 1) {
          const cell = sheet[XLSX.utils.encode_cell({ r: row, c: col })];
          if (!cell) continue;
          cell.s = { ...(cell.s || {}), border, alignment: { vertical: 'center', horizontal: row < 3 ? 'center' : [4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15].includes(col) ? 'right' : 'left' } };
          if (row === 0) cell.s = { ...cell.s, font: { bold: true, sz: 14 }, alignment: { vertical: 'center', horizontal: 'center' } };
          if (row === 2) cell.s = { ...cell.s, font: { bold: true, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '1F4E78' } } };
          if (row > 2 && row < rows.length - 1 && row % 2 === 0) cell.s = { ...cell.s, fill: { fgColor: { rgb: 'F2F2F2' } } };
          if (row === rows.length - 1) cell.s = { ...cell.s, font: { bold: true }, border: { ...border, top: { style: 'medium', color: { rgb: '555555' } } } };
          if ([5, 6, 8, 11, 12, 13, 14].includes(col)) cell.z = '₱#,##0.00;[Red]-₱#,##0.00';
          if (col === 15) cell.z = '0.0%';
          if (col === 3 && row > 2) cell.z = 'mm/dd/yyyy';
        }
      }
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, 'Farm Profit Report');
      const reportFileName = reportBatches.length === 1
        ? `${reportBatchName(reportBatches[0])} Profit Report.xlsx`
        : 'Sold Batches Profit Report.xlsx';
      XLSX.writeFile(workbook, reportFileName);
    } catch (err) {
      setError(err.message || 'Unable to generate the farm profit report');
    }
  };

  const recordedSaleBatchIds = new Set(sales
    .filter((sale) => sale.sale_date && sale.revenue !== null && sale.revenue !== undefined)
    .map((sale) => String(sale.batch_id)));
  const soldBatchReportItems = soldReportBatches
    .map((batch) => ({
      name: `${/^batch-\d+$/i.test(String(batch.batch_code || '')) ? `Batch-${String(batch.batch_code).split('-')[1].padStart(2, '0')}` : batchDisplayNames.get(String(batch.id)) || 'Batch-XX'} Profit Report`,
      desc: 'Individual pigs, final weights, feed, vaccines, and profit (.xlsx)',
      batchCode: batch.batch_code,
      xlsx: true,
    }));
  const profitReportItems = loading ? [] : soldBatchReportItems;

  return (
    <div className="dashboard-theme mobile-screen-shell w-full relative overflow-hidden flex flex-col">
      <div className="absolute inset-0">
        <img src={backgroundImage} alt="Farm Background" className="w-full h-full object-cover saturate-[0.65] brightness-[0.9] blur-[2px]" />
      </div>
      <div className="absolute inset-0 bg-gradient-to-br from-[#F4F7F5]/80 via-[#EDF3EF]/72 to-[#DCE9E1]/76" />

      <div className="relative z-10 flex flex-col flex-1 min-h-0">
        {/* Header */}
        <div className="px-4 md:px-8 lg:px-12 pt-3 pb-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <button
                onClick={() => navigate('/dashboard')}
                className="md:hidden w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
              >
                <ArrowLeft className="w-4 h-4 text-gray-700" />
              </button>
              <h1 className="text-lg font-bold text-gray-900">Analytics & Reports</h1>
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="px-4 md:px-8 lg:px-12 pb-3">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <button
                onClick={() => setShowDateDropdown(!showDateDropdown)}
                className="w-full px-4 py-2 bg-white/30 backdrop-blur-lg border border-white/40 rounded-xl text-sm font-semibold text-gray-900 flex items-center justify-between shadow-lg"
              >
                {dateRange.startsWith('Custom: ') ? 'Custom range' : dateRange} <ChevronDown className="w-4 h-4" />
              </button>
              {showDateDropdown && (
                <div className="absolute top-full mt-2 w-full bg-white/90 backdrop-blur-xl border border-white/40 rounded-xl shadow-2xl overflow-hidden z-20">
                  {['This month', 'Last 30 days', 'Last 90 days', 'Custom range'].map((option) => (
                    <button
                      key={option}
                      onClick={() => {
                        if (option === 'Custom range') openCustomRange();
                        else {
                          setDateRange(option);
                          setShowCustomRange(false);
                        }
                        setShowDateDropdown(false);
                      }}
                      className="w-full px-4 py-2 text-left text-sm text-gray-900 hover:bg-green-100/50 transition-colors"
                    >
                      {option}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="relative flex-1">
              <button
                onClick={() => setShowBatchDropdown(!showBatchDropdown)}
                className="w-full px-4 py-2 bg-white/30 backdrop-blur-lg border border-white/40 rounded-xl text-sm font-semibold text-gray-900 flex items-center justify-between shadow-lg"
              >
                {selectedBatchLabel} <ChevronDown className="w-4 h-4" />
              </button>
              {showBatchDropdown && (
                <div className="absolute top-full mt-2 w-full bg-white/90 backdrop-blur-xl border border-white/40 rounded-xl shadow-2xl overflow-hidden z-20">
                  {[
  'All Batches',
  ...batches
    .filter((b) => String(b.status || '').trim().toLowerCase() === 'active')
    .sort((a, b) => a.batch_code.localeCompare(b.batch_code, undefined, { numeric: true }))
    .map((b) => b.batch_code)
].filter(Boolean).map((option) => (
                    <button
                      key={option}
                      onClick={() => {
                        setSelectedBatch(option);
                        setShowBatchDropdown(false);
                      }}
                      className="w-full px-4 py-2 text-left text-sm text-gray-900 hover:bg-green-100/50 transition-colors"
                    >
                      {option === 'All Batches' ? option : batchDisplayNames.get(String(batches.find((batch) => batch.batch_code === option)?.id)) || 'Batch'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          {dateRange.startsWith('Custom: ') && (
            <p className="mt-2 text-xs font-medium text-gray-800">{dateRange.slice(8)}</p>
          )}
          {showCustomRange && (
            <div className="mt-3 rounded-xl border border-white/40 bg-white/80 p-4 shadow-lg space-y-3">
              <h2 className="text-sm font-semibold text-gray-900">Custom date range</h2>
              <label className="block text-sm text-gray-800">
                Start date
                <input type="date" value={customFrom} max={customTo || today}
                  onChange={(event) => setCustomFrom(event.target.value)}
                  className="mt-1 block w-full min-w-0 rounded-lg border border-gray-300 bg-white p-2 text-gray-900" />
              </label>
              <label className="block text-sm text-gray-800">
                End date
                <input type="date" value={customTo} min={customFrom || undefined} max={today}
                  onChange={(event) => setCustomTo(event.target.value)}
                  className="mt-1 block w-full min-w-0 rounded-lg border border-gray-300 bg-white p-2 text-gray-900" />
              </label>
              {!validCustomRange && <p className="text-xs text-red-700">Select valid dates in order, no later than today.</p>}
              <div className="flex gap-2">
                <button type="button" onClick={() => setShowCustomRange(false)}
                  className="flex-1 rounded-lg border border-gray-300 p-2 text-sm text-gray-800">Cancel</button>
                <button type="button" disabled={!validCustomRange} onClick={() => {
                  if (!validCustomRange) return;
                  setDateRange(`Custom: ${customFrom} to ${customTo}`);
                  setShowCustomRange(false);
                }} className="flex-1 rounded-lg bg-green-700 p-2 text-sm font-semibold text-white disabled:opacity-50">Apply Date Range</button>
              </div>
            </div>
          )}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto mobile-page-content px-4 md:px-8 lg:px-12 pb-24 relative">
          <div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
            <div className="analytics-summary-card bg-white/20 backdrop-blur-lg rounded-2xl p-4 border border-white/30 shadow-lg">
              <div className="analytics-summary-label mb-2 text-xs text-gray-700 font-semibold uppercase tracking-wide">Feed Stock</div>
              <div className="analytics-summary-value font-bold text-gray-900">{Number(totalFeedStock).toLocaleString('en-PH', { maximumFractionDigits: 2 })} <span className="whitespace-nowrap">kg</span></div>
              <div className="analytics-summary-caption text-xs text-gray-600">Total remaining</div>
            </div>
            <div className="analytics-summary-card bg-white/20 backdrop-blur-lg rounded-2xl p-4 border border-white/30 shadow-lg">
              <div className="analytics-summary-label mb-2 text-xs text-gray-700 font-semibold uppercase tracking-wide">Vaccinations</div>
              <div className="analytics-summary-value font-bold text-gray-900">
                {vaccinationSummary.totalDoses} <span className="whitespace-nowrap">doses</span>
              </div>
              <div className="analytics-summary-caption text-xs text-gray-600">
                {vaccinationSummary.completed} completed ·{' '}
                {vaccinationSummary.scheduled} scheduled
              </div>
            </div>
            <div className="analytics-summary-card bg-white/20 backdrop-blur-lg rounded-2xl p-4 border border-white/30 shadow-lg">
              <div className="analytics-summary-label mb-2 text-xs text-gray-700 font-semibold uppercase tracking-wide">Operating costs</div>
              <div className="analytics-summary-value font-bold text-gray-900">
                {financialSummary?.totalOperatingCosts == null
                  ? financialLoading ? 'Calculating…' : 'Unavailable'
                  : formatCurrency(financialSummary.totalOperatingCosts)}
              </div>
              <div className="analytics-summary-caption text-xs text-gray-600">{dateRange}</div>
            </div>
  <div className="analytics-summary-card bg-white/20 backdrop-blur-lg rounded-2xl p-4 border border-white/30 shadow-lg">
  <div className="analytics-summary-label mb-2 text-xs text-gray-700 font-semibold uppercase tracking-wide">
    Batches
  </div>

  <div className="analytics-summary-value font-bold text-gray-900">
    {batches.filter(batch =>
      String(batch.status).toLowerCase() === 'active'
    ).length}
  </div>

  <div className="analytics-summary-caption text-xs text-gray-600">
    Active batches
  </div>
</div>
          </div>

          <BatchGrowthChart
            model={batchGrowthChartModel}
            loading={batchGrowthHistory.loading}
            available={batchGrowthHistory.available}
            message={batchGrowthHistory.message}
          />

          {/* Live web pig price analysis */}
          <div className="bg-white/45 backdrop-blur-xl rounded-[1.75rem] border border-white/60 p-4 shadow-lg mb-4">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-semibold text-gray-900">Hog Prices</h3>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void requestAiPriceAnalysis(pigPriceLocations)} disabled={marketRefreshLoading || aiAnalysisLoading} className="inline-flex items-center gap-1 rounded-xl bg-[#ad1457] px-3 py-2 text-[10px] font-bold text-white shadow-md transition hover:bg-[#8f1048] disabled:cursor-not-allowed disabled:opacity-60">
                  <Sparkles size={13} />{aiAnalysisLoading ? 'Generating…' : 'Generate AI analysis'}
                </button>
                <button type="button" onClick={refreshMarketPrices} disabled={marketRefreshLoading || aiAnalysisLoading} className="inline-flex items-center gap-1 rounded-xl bg-pink-600 px-3 py-2 text-[10px] font-bold text-white shadow-md transition hover:bg-pink-700 disabled:cursor-not-allowed disabled:opacity-60">
                  <RefreshCw size={13} className={marketRefreshLoading ? 'animate-spin' : ''} />{marketRefreshLoading ? 'Refreshing' : 'Refresh prices'}
                </button>
              </div>
            </div>
            <div className="space-y-2">
              {marketPriceObservations.length === 0 && !loading && (
                <p className="rounded-2xl border border-white/70 bg-white/65 px-3 py-4 text-sm text-gray-600">
                  No sourced price references are available to display right now.
                </p>
              )}
              {marketPriceObservations.map((point) => {
                const isSelected = point.location === selectedPriceLocation;
                const hasPrice = point.pricePhpPerKg != null && Number.isFinite(Number(point.pricePhpPerKg)) && Number(point.pricePhpPerKg) > 0;
                const hasRange = point.priceMinPhpPerKg != null && point.priceMaxPhpPerKg != null
                  && Number.isFinite(Number(point.priceMinPhpPerKg)) && Number.isFinite(Number(point.priceMaxPhpPerKg))
                  && Number(point.priceMinPhpPerKg) !== Number(point.priceMaxPhpPerKg);
                const hasDisplayPrice = hasPrice || hasRange;
                const displayedPrice = hasRange
                  ? `${formatPricePerKg(point.priceMinPhpPerKg)}–${formatPricePerKg(point.priceMaxPhpPerKg)}`
                  : hasPrice ? formatPricePerKg(point.pricePhpPerKg) : '—';
                return (
                  <div key={point.location}>
                    <button
                      type="button"
                      disabled={!hasPrice}
                      onClick={() => hasPrice && setSelectedPriceLocation(point.location)}
                      className={`flex w-full items-center gap-3 rounded-2xl border px-3 py-3 text-left transition-all disabled:cursor-default ${
                        isSelected
                          ? 'border-pink-300 bg-pink-50/80 ring-2 ring-pink-200'
                          : 'border-white/70 bg-white/65 hover:bg-white/85'
                      }`}
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-50 text-gray-500">
                        <MapPin size={16} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2 text-xs font-semibold text-gray-900">
                          {point.location}
                          {point.verificationStatus === 'user-provided-screenshot' && <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-800">NOT INDEPENDENTLY VERIFIED</span>}
                        </span>
                        <span className="mt-1 block truncate text-[10px] text-gray-500">
                          {`${point.unit || 'PHP/kg liveweight'} · ${point.period || priceUpdatedLabel}`}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className={`block text-lg font-bold ${hasDisplayPrice ? 'text-gray-900' : 'text-gray-400'}`}>{displayedPrice}</span>
                        <span className="block text-[10px] text-emerald-600">{hasPrice ? 'per kg' : 'reported range per kg'}</span>
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>

            {officialPricePoints.length > 0 && (
              <div className="mt-3 text-[10px] text-gray-500">Provincial prices are broad references; local buyer offers may differ.</div>
            )}
            {pigPriceError && <div className="mt-2 text-xs text-red-600">{pigPriceError}</div>}
            {marketRefreshError && <div className="mt-2 text-xs text-red-600">{marketRefreshError}</div>}
            {aiAnalysisError && <div className="mt-2 text-xs text-red-600">{aiAnalysisError}</div>}
            {aiAnalysis?.generatedAt && <div className="mt-2 text-[10px] text-gray-500">Last successful analysis: {new Date(aiAnalysis.generatedAt).toLocaleString()}</div>}
            {aiAnalysis && (aiAnalysis._stale || aiAnalysis._cached || aiAnalysis._refreshFailed) && <p className="mt-1 text-[10px] text-amber-700">Showing a cached or older analysis; current source records could not be verified.</p>}
            {aiAnalysis && (
              <div className="mt-4 rounded-[1.5rem] border border-[#ffd1df] bg-white/90 p-5 shadow-[0_12px_28px_rgba(255, 47, 114, 0.12)]">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-bold leading-tight text-[#ad1457]">
                    <Sparkles size={16} />
                    <span>Hog Price Analytics</span>
                  </div>
                  <span className="rounded-full bg-pink-50 px-2 py-1 text-[10px] font-semibold text-pink-700">
                    {aiAnalysis.provider === 'local-reference-fallback' || !aiAnalysis.analytics ? 'Source-based review' : 'AI-assisted review'}
                  </span>
                </div>
                
<div className="space-y-5">

  {/* Market Conditions */}
  <section>
    <h4 className="mb-2 text-sm font-bold text-gray-800">
      Market Conditions
    </h4>

    <p className="whitespace-pre-line text-left text-sm leading-7 text-gray-700">
      {priceAnalytics.descriptive}
    </p>
  </section>

  {/* Market Interpretation */}
  <section>
    <h4 className="mb-2 text-sm font-bold text-gray-800">
      Market Interpretation
    </h4>

    <p className="whitespace-pre-line text-left text-sm leading-7 text-gray-700">
      {priceAnalytics.diagnostic}
    </p>
  </section>

  {/* Recommendations */}
  {priceAnalytics.prescriptive && (
    <section>
      <h4 className="mb-2 text-sm font-bold text-[#ad1457]">
        Recommendations
      </h4>

      <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-gray-700">
        {priceAnalytics.prescriptive
          .split(/\r?\n/)
          .map((item) =>
            item
              .replace(/^\s*(?:[-•*]|\d+[.)])\s*/, '')
              .trim()
          )
          .filter(Boolean)
          .map((recommendation, index) => (
            <li key={index}>
              {recommendation}
            </li>
          ))}
      </ul>
    </section>
  )}

</div>

                {aiAnalysis.sources?.length > 0 && (
                  <p className="mt-3 text-[10px] text-gray-500">Verified official records cited: {aiAnalysis.sources.length}</p>
                )}
              </div>
            )}
            {marketHistory.length > 1 && (
              <div className="mt-4 rounded-2xl border border-white/60 bg-white/55 p-3">
                <div className="mb-2 text-xs font-semibold text-gray-800">Historical observed prices</div>
                <ResponsiveContainer width="100%" height={180}>
                  <LineChart data={marketHistory.slice(0, 90).map((row) => ({
                    date: row.observed_date || row.retrieved_at?.slice(0, 10),
                    price: Number(row.price_average),
                  })).filter((row) => Number.isFinite(row.price)).reverse()}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                    <XAxis dataKey="date" tick={{ fontSize: 9 }} />
                    <YAxis tick={{ fontSize: 9 }} label={{ value: 'PHP/kg', angle: -90, position: 'insideLeft', style: { fontSize: 9 } }} />
                    <Tooltip />
                    <Line type="monotone" dataKey="price" stroke="#f5125d" strokeWidth={2} dot={false} name="Observed price" />
                  </LineChart>
                </ResponsiveContainer>
                <div className="text-[10px] text-gray-500">Observed records only. Missing dates are not interpolated.</div>
              </div>
            )}
            {marketForecast?.results?.some((result) => result.status === 'forecasted') && (
              <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50/70 p-3">
                <div className="mb-2 text-xs font-semibold text-amber-900">4-week statistical price forecast</div>
                <div className="space-y-2">
                  {marketForecast.results.filter((result) => result.status === 'forecasted').map((result) => (
                    <div key={result.municipality} className="flex items-center justify-between gap-3 rounded-xl bg-white/60 px-3 py-2">
                      <div>
                        <div className="text-xs font-semibold text-gray-900">{result.municipality}</div>
                        <div className="text-[10px] text-gray-500">MAE ₱{result.evaluation?.meanAbsoluteErrorPhpPerKg ?? '—'}/kg · {result.historyPoints} observations</div>
                      </div>
                      <div className="text-right text-sm font-bold text-amber-800">
                        {result.forecast?.[0] ? formatPricePerKg(result.forecast[0].predictedPricePhpPerKg) : '—'}
                        <div className="text-[10px] font-normal text-amber-700">{result.forecast?.[0]?.weekStart || '—'}</div>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-2 text-[10px] text-gray-500">Forecasts require at least eight dated observations and are not guaranteed buyer quotes.</div>
              </div>
            )}
          </div>

          <div className="bg-white/20 backdrop-blur-lg rounded-2xl border border-white/30 p-4 shadow-lg mb-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-semibold text-gray-900">Feed Consumption: Actual vs Forecast</h3>
                {feedHistoryLabel !== 'Synthetic history' && (
                  <p className="mt-1 text-[10px] text-[#555B6E]">Recorded usage compared with the next-week forecast</p>
                )}
              </div>
              <div className="flex items-center gap-2 text-[10px] font-semibold">
                <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-emerald-700">● Actual</span>
                <span className="rounded-full bg-pink-100 px-2.5 py-1 text-pink-700">● Forecast</span>
              </div>
            </div>
            <div className="rounded-xl border border-white/60 bg-white/55 p-3">
              <ResponsiveContainer width="100%" height={190}>
                <LineChart data={feedConsumptionData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="4 4" stroke="#D9DCE7" vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 9, fill: '#555B6E' }} stroke="#A7ADBE" tickLine={false} axisLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: '#555B6E' }} stroke="#A7ADBE" tickLine={false} axisLine={false} width={34} />
                  <Tooltip
                    contentStyle={{ borderRadius: 12, border: '1px solid #ffd1df', boxShadow: '0 8px 20px rgba(37,40,56,0.12)', fontSize: 12 }}
                    labelStyle={{ color: '#252838', fontWeight: 700 }}
                    formatter={(value, name, item) => [
                      `${value} kg`,
                      item?.payload?.forecastAnchor && name === 'forecast'
                        ? 'Forecast baseline'
                        : name === 'actual' ? 'Actual' : 'Forecast',
                    ]}
                  />
                  <Legend verticalAlign="top" align="right" height={26} iconType="circle" wrapperStyle={{ fontSize: 10, color: '#555B6E' }} formatter={(value) => value === 'actual' ? 'Actual' : 'Forecast'} />
                  {forecastStartDate && <ReferenceLine x={forecastStartDate} stroke="#f77f9f" strokeDasharray="5 5" strokeWidth={1.5} label={{ value: 'Forecast starts', position: 'insideTopRight', fill: '#ad1457', fontSize: 10 }} />}
                  <Line type="monotone" dataKey="actual" stroke="#059669" strokeWidth={3} dot={{ fill: '#059669', stroke: '#FFFFFF', strokeWidth: 2, r: 4 }} activeDot={{ r: 6 }} name="actual" connectNulls={false} />
                  <Line
                    type="monotone"
                    dataKey="forecast"
                    stroke="#f5125d"
                    strokeWidth={3}
                    strokeDasharray="7 5"
                    dot={(props) => props.payload?.period === 'Forecast' ? <circle cx={props.cx} cy={props.cy} r={4} fill="#f5125d" stroke="#FFFFFF" strokeWidth={2} /> : null}
                    activeDot={(props) => props.payload?.period === 'Forecast' ? <circle cx={props.cx} cy={props.cy} r={6} fill="#f5125d" stroke="#FFFFFF" strokeWidth={2} /> : null}
                    name="forecast"
                    connectNulls={false}
                  >
                    <ErrorBar dataKey="errorRange" width={4} strokeWidth={1.5} stroke="#ffd1df" />
                  </Line>
                </LineChart>
              </ResponsiveContainer>
            </div>
            {feedForecastError && <p className="text-[10px] text-red-700 mb-2">{feedForecastError}</p>}

            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] text-gray-600">Statistical forecast remains available without AI.</span>
              <button type="button" onClick={() => void generateFeedAiAnalysis()} disabled={!feedForecast || feedForecast.status !== 'forecasted' || feedForecastAiLoading} className="inline-flex items-center gap-1 rounded-xl bg-[#ad1457] px-3 py-2 text-[10px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">
                <Sparkles size={13} />{feedForecastAiLoading ? 'Generating…' : 'Generate AI analysis'}
              </button>
            </div>

            <FeedForecastPlanSummary
              metrics={feedForecastMetrics}
              stockSnapshot={feedStockSnapshot}
              formatCurrency={formatCurrency}
            />

            {feedForecastAi && (
              <div className="bg-white/90 border border-[#ffd1df] rounded-xl p-4 mb-3 shadow-sm">
                <div className="flex items-center justify-between gap-2 mb-2"><span className="text-sm font-bold text-[#ad1457]">AI Feed Forecast Interpretation</span><span className="text-[10px] uppercase font-bold text-[#f5125d]">{feedForecastAi.riskLevel || 'unknown'} risk</span></div>
                {(feedForecastAi._scopeKey !== `${selectedBatch}:${dateRange}` || analysisIsOlder(feedForecastAi, hashAnalysisInputs(feedForecast))) && <p className="mb-2 text-xs text-amber-700">Previous analysis — report inputs may have changed.</p>}
                {feedForecastAi.generatedAt && <p className="mb-2 text-[10px] text-gray-500">Generated {new Date(feedForecastAi.generatedAt).toLocaleString()}</p>}
                <AIInterpretation analysis={feedForecastAi} kind="feed" />
              </div>
            )}
            {feedForecastAiError && <p className="text-[10px] text-amber-800 mb-2">AI suggestion unavailable: {feedForecastAiError}</p>}
          </div>

          {/* Profit Analysis */}
          <div className="bg-white/20 backdrop-blur-lg rounded-2xl border border-white/30 p-4 shadow-lg mb-4">
            <h3 className="font-semibold text-gray-900 mb-3">Financial Summary</h3>
            <div className="space-y-2 mb-3 text-sm">
              <div className="analytics-cost-row flex justify-between"><span>Actual recorded sales (period)</span><strong className="analytics-financial-value">{financialSummary?.actualRevenue == null ? 'Unavailable' : formatCurrency(financialSummary.actualRevenue)}</strong></div>
              <div className="analytics-cost-row flex justify-between"><span>Recorded expense outflows (including inventory purchases)</span><strong className="analytics-financial-value">{financialSummary?.recordedExpenses == null ? 'Unavailable' : formatCurrency(financialSummary.recordedExpenses)}</strong></div>
              <div className="analytics-cost-row flex justify-between"><span>Recorded ledger balance (sales less recorded outflows; not full profit)</span><strong className="analytics-financial-value">{financialSummary?.recordedProfit == null ? 'Unavailable' : formatCurrency(financialSummary.recordedProfit)}</strong></div>

              {financialError && <p className="text-xs text-red-700">{financialError}</p>}
            </div>

            {financialLoading && <p className="text-xs text-gray-600 mb-2">Loading stored financial summary…</p>}
            <div className="space-y-2 mb-3">
              <div className="analytics-cost-row flex items-center justify-between text-sm">
                <span className="text-gray-700">Estimated standing batch value (total recorded weight)</span>
                <span className="analytics-financial-value font-bold text-green-600">
                  {financialSummary?.standingValueAvailable ? formatCurrency(financialSummary.standingValue) : 'Unavailable'}
                </span>
              </div>
              {financialSummary?.priceBasis && (
                <div className="text-[10px] text-green-700 mb-2">
                  Standing value estimate uses {financialSummary.priceBasis}{financialSummary.pricePerKg == null ? '' : ` at ${formatPricePerKg(financialSummary.pricePerKg)} per kg`}.
                </div>
              )}
              <div className="border-t border-white/30 pt-2">
                <div className="text-xs text-gray-600 mb-2">Consumption-basis operating costs — {dateRange}:</div>
                <div className="analytics-cost-row flex items-center justify-between text-sm mb-1">
                  <span className="text-gray-700 ml-2">Feed consumed (transaction-time cost)</span>
                  <span className="analytics-financial-value text-gray-900">{financialSummary?.feedUsageCost == null ? 'Unavailable' : formatCurrency(financialSummary.feedUsageCost)}</span>
                </div>
                <div className="analytics-cost-row flex items-center justify-between text-sm mb-1">
                  <span className="text-gray-700 ml-2">Vaccines consumed (transaction-time cost)</span>
                  <span className="analytics-financial-value text-gray-900">{financialSummary?.vaccineUsageCost == null ? 'Unavailable' : formatCurrency(financialSummary.vaccineUsageCost)}</span>
                </div>
                <div className="analytics-cost-row flex items-center justify-between text-sm mb-1">
                  <span className="text-gray-700 ml-2">Other recorded operating expenses</span>
                  <span className="analytics-financial-value text-gray-900">{financialSummary?.operationalRecordedExpenses == null ? 'Unavailable' : formatCurrency(financialSummary.operationalRecordedExpenses)}</span>
                </div>
                <div className="analytics-cost-row flex items-center justify-between text-sm mb-1">
                  <span className="text-gray-500 ml-2">Inventory purchase outflow (separate)</span>
                  <span className="analytics-financial-value text-gray-600">{financialSummary?.inventoryPurchaseExpenditure == null ? 'Unavailable' : formatCurrency(financialSummary.inventoryPurchaseExpenditure)}</span>
                </div>
                <InventoryPurchaseBreakdown summary={financialSummary} formatCurrency={formatCurrency} />
                {(financialSummary?.missingFeedCostCount || 0) > 0 && (
                  <div className="ml-2 mb-2 text-xs text-amber-700">
                    {financialSummary.missingFeedCostCount} feed record(s) lack a valid transaction-time quantity or price; feed and total costs are unavailable.
                  </div>
                )}
                {(financialSummary?.missingVaccineCostCount || 0) > 0 && (
                  <div className="ml-2 mb-2 text-xs text-amber-700">
                    {financialSummary.missingVaccineCostCount} vaccination record(s) lack a valid dose or transaction-time price; vaccine and total costs are unavailable.
                  </div>
                )}
                {(financialSummary?.missingExpenseAmountCount || 0) > 0 && (
                  <div className="ml-2 mb-2 text-xs text-amber-700">
                    {financialSummary.missingExpenseAmountCount} recorded expense row(s) have an invalid amount; expense and consumption-basis operating totals are unavailable.
                  </div>
                )}
                <div className="analytics-cost-row flex items-center justify-between text-sm font-semibold border-t border-white/30 pt-2 mt-2">
                  <span className="text-gray-900">Total operating costs (inventory purchases excluded)</span>
                  <span className="analytics-financial-value text-red-600">{financialSummary?.totalOperatingCosts == null ? 'Unavailable' : formatCurrency(financialSummary.totalOperatingCosts)}</span>
                </div>
              </div>
              <div className="analytics-cost-row flex justify-between text-sm mt-3"><span>Accumulated active batch costs (all recorded dates)</span><strong>{lifetimeCosts === null ? 'Unavailable / incomplete' : formatCurrency(lifetimeCosts)}</strong></div>
              <p className="text-xs text-gray-600">Recorded batch-attributed costs only; unallocated farm expenses and missing lifecycle costs are excluded.</p>
              <div className="analytics-net-summary flex items-center justify-between bg-green-100/60 rounded-lg p-3 mt-3">
                <span className="analytics-net-summary-label font-bold text-gray-900">Estimated standing value less accumulated recorded batch costs</span>
                <div className="analytics-net-summary-details text-right">
                  <div className="analytics-net-summary-amount text-2xl font-bold text-green-600">
                    {lifetimeNet === null ? 'Unavailable' : formatCurrency(lifetimeNet)}
                  </div>
                  <span className="analytics-net-summary-badge px-2 py-0.5 bg-green-500 text-white rounded-full text-xs font-semibold">
                    {lifetimeNet !== null
                      ? 'Estimate only'
                      : financialLoading ? 'Calculating estimate' : 'Estimate unavailable'}
                  </span>
                </div>
              </div>
            </div>

            <div className="bg-white/55 border border-[#ffd1df] rounded-xl p-4 mt-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <h4 className="text-sm font-bold text-[#ad1457]">AI Financial Interpretation</h4>
                <button type="button" onClick={() => void generateProfitAiAnalysis()} disabled={profitAiLoading || loading || batchWeightLoading || (!financial && !batches.length)} className="rounded-lg bg-[#ad1457] px-3 py-2 text-[10px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{profitAiLoading ? 'Generating…' : 'Generate AI analysis'}</button>
                {['low', 'medium', 'high'].includes(String(profitAiResult?.aiAnalysis?.riskLevel || '').toLowerCase()) && (
                  <span className="text-[10px] uppercase font-bold text-[#f5125d]">
                    {String(profitAiResult.aiAnalysis.riskLevel).toLowerCase()} risk
                  </span>
                )}
              </div>

              <p className="text-xs text-gray-600 mb-2">AI analysis uses selected-period costs and current standing value, not the accumulated-cost estimate above. It is not full lifecycle profit.</p>
              {profitAiLoading && <p className="text-sm text-gray-600">Analyzing financial results…</p>}
              {profitAiError && <p className="text-sm text-amber-800">{profitAiError}</p>}
              {analysisIsOlder(profitAiResult, currentProfitKey) && <p className="text-xs text-amber-700">Previous analysis — report inputs may have changed.</p>}
              {profitAiResult?.available === false && <p className="text-sm text-gray-600">{profitAiResult.message}</p>}
              {profitAiResult?.available && <ProfitAnalysisView
                deterministic={profitAiResult.deterministic}
                analysis={profitAiResult.aiAnalysis}
                formatCurrency={formatCurrency}
                formatPricePerKg={formatPricePerKg}
              />}
            </div>

            {/* Expense Breakdown Chart */}
            <div className="bg-white/40 rounded-xl p-3 mb-3">
              <div className="text-sm font-semibold text-gray-900 mb-2">
                Expenses
              </div>
              {expenseBreakdown.length > 0 ? (
                <div className="flex items-center justify-between">
                  <ResponsiveContainer width="40%" height={120}>
                    <PieChart>
                      <Pie
                        data={expenseBreakdown}
                        dataKey="value"
                        cx="50%"
                        cy="50%"
                        innerRadius={25}
                        outerRadius={45}
                      >
                        {expenseBreakdown.map((entry, index) => (
                          <Cell key={`pie-${index}`} fill={entry.color} />
                        ))}
                      </Pie>
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="flex-1 space-y-2">
                    {expenseBreakdown.map((item) => (
                      <div key={item.name} className="flex items-center gap-2">
                        <div className="w-3 h-3 rounded-full" style={{ backgroundColor: item.color }}></div>
                        <div className="text-xs text-gray-700 flex-1">{item.name}</div>
                        <div className="text-right text-xs font-semibold text-gray-900">
                          <div>{formatCurrency(item.value)}</div>
                          {Math.round(
                            (item.value /
                              (expenseBreakdown.reduce((sum, entry) => sum + entry.value, 0) || 1)) *
                              100
                          )}
                          %
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="py-8 text-center text-sm text-gray-600">
                  {financial ? 'No expenses recorded in this period.' : 'Expense breakdown is unavailable until financial records load.'}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-[#ffd1df] bg-white/90 p-4 mb-3 shadow-sm">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-[#ad1457]"><Sparkles size={14} /> AI Expense Analysis</div>
                <button type="button" onClick={() => void generateExpenseAiAnalysis()} disabled={!expenseAiRequest || expenseAiLoading} className="rounded-lg bg-[#ad1457] px-3 py-2 text-[10px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{expenseAiLoading ? 'Generating…' : 'Generate AI analysis'}</button>
              </div>
              {expenseAiLoading && <p className="text-sm text-[#555B6E]">Analyzing recorded expense categories...</p>}
              {expenseAiError && <p className="text-xs text-red-700">{expenseAiError}</p>}
              {expenseAiAnalysis?.generatedAt && <p className="mb-2 text-[10px] text-gray-500">Last successful analysis: {new Date(expenseAiAnalysis.generatedAt).toLocaleString()}</p>}
              {expenseAiAnalysis && (analysisIsOlder(expenseAiAnalysis, expenseAiRequest?.cacheKey) || expenseAiAnalysis._stale || expenseAiAnalysis._cached || expenseAiAnalysis._refreshFailed) && <p className="mb-2 text-[10px] text-amber-700">Showing a cached or older analysis; it has not been updated for the current refresh.</p>}
              {expenseAiAnalysis && (
                <>
                  <p className="text-left text-sm leading-6 text-[#252838]">{expenseAiAnalysis.analysis}</p>
                  <p className="text-left text-sm leading-6 text-[#252838] mt-3"><strong className="text-[#ad1457]">Suggestion:</strong> {expenseAiAnalysis.suggestion}</p>
                  {expenseAiAnalysis.actions?.length > 0 && <ul className="list-disc pl-4 mt-3 text-[10px] text-[#555B6E]">{expenseAiAnalysis.actions.map((action) => <li key={action}>{action}</li>)}</ul>}
                  {expenseAiAnalysis.limitations?.length > 0 && <p className="text-[10px] text-[#6B7280] mt-3">{expenseAiAnalysis.limitations.join(' ')}</p>}
                </>
              )}
              {!expenseAiLoading && !expenseAiError && !expenseAiAnalysis && <p className="text-sm text-[#555B6E]">No recorded expenses are available for this filter.</p>}
              <p className="text-[10px] text-[#6B7280] mt-3">AI interpretation is advisory and uses expense-ledger categories. Feed and vaccine usage costs are calculated separately; the AI does not create or modify records.</p>
            </div>

            {/* Profit Trend */}
            <div className="bg-white/40 rounded-xl p-3">
              <div className="text-sm font-semibold text-gray-900 mb-2">Monthly Recorded Ledger Balance</div>
              {profitTrend.length === 0 && <p className="text-xs text-gray-600">{financial ? 'No dated sales or expenses recorded in this period.' : 'Recorded monthly results unavailable.'}</p>}
              <ResponsiveContainer width="100%" height={120}>
                <BarChart data={profitTrend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                  <XAxis dataKey="month" tick={{ fontSize: 10 }} stroke="#6B7280" />
                  <YAxis tick={{ fontSize: 10 }} stroke="#6B7280" />
                  <Tooltip />
                  <Bar dataKey="profit" name="Recorded ledger balance" fill="#10B981" radius={[8, 8, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Generate Reports */}
          <div className="bg-white/20 backdrop-blur-lg rounded-2xl border border-white/30 overflow-hidden shadow-lg mb-4">
            <div className="p-4 border-b border-white/20">
              <h3 className="font-semibold text-gray-900">Generate Reports</h3>
            </div>
            <div className="divide-y divide-white/20">
              {[...profitReportItems].map((report) => (
                <div key={report.name} className="p-4 flex items-center justify-between">
                  <div className="flex items-start gap-3 flex-1">
                    <FileText className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" />
                    <div>
                      <div className="font-medium text-gray-900 text-sm">{report.name}</div>
                      <div className="text-xs text-gray-600 mt-0.5">{report.desc}</div>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => report.xlsx ? handleDownloadProfitReport(report.batchCode) : handleDownloadReport(report.name)}
                      className="w-8 h-8 bg-white/30 backdrop-blur-lg rounded-lg flex items-center justify-center active:scale-95 transition-transform"
                    >
                      <Download className="w-4 h-4 text-gray-700" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
          </div>
        </div>

        <BottomNav active="Reports" />
      </div>
    </div>
  );
}