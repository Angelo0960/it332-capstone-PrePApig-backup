import { useState, useEffect, useRef } from 'react';

import { useNavigate } from 'react-router-dom';
import {
  Home,
  ChartNoAxesCombined,
  Tag,

  Bell,
  X,
  Plus,

  User,
  LogOut,
  Wheat,
  Syringe,
  CalendarClock,

  Trash2,
  Pencil,
  PiggyBank,
  AlertTriangle,
} from 'lucide-react';
import pigImage from '../../src/assets/Gemini_Generated_Image_92oun292oun292ou-removebg-preview (1).webp';
import durocPigImage from '../assets/duroc.webp';
import pietrainPigImage from '../assets/pietrain.webp';
import backgroundImage from '../../src/assets/Gemini_Generated_Image_o4e5bbo4e5bbo4e5.webp';
import BottomNav from '../components/BottomNav';
// ─── IMPORT FROM CENTRAL api.js ───────────────────────────────
import { API_BASE, getAuthHeaders } from '../api.js';
import { formatCurrency } from '../utils/formatters.js';
import { getUserCacheKey, readCache, writeCache } from '../utils/cache.js';
import { PIG_BREEDS } from '../utils/breeds.js';
import { buildBatchDisplayNames } from '../utils/batchNames.js';
import { useConfirmation } from '../components/ConfirmationDialog.jsx';
import { getAgeOnDate, getVaccinationScheduleForAge, getCompletedVaccinationScheduleKeys } from '../utils/vaccinationSchedule.js';
import { subscribeToFinancialDataChanges } from '../utils/financialRefresh.js';
// ────────────────────────────────────────────────────────────────

const DEFAULT_ESTIMATED_PRICE_PER_KG = 170;

const getPigImageForBreed = (breed) => {
  const normalizedBreed = String(breed || '').trim().toLowerCase();
  if (normalizedBreed === 'duroc') return durocPigImage;
  if (normalizedBreed === 'pietrain') return pietrainPigImage;
  return pigImage;
};

const getVaccinationMetrics = (records, batch) => {
  const currentDate = getTodayDate();
  const currentAge = getAgeOnDate(batch, currentDate, getCurrentBatchDay(batch), currentDate) ?? 0;
  const occurrences = getVaccinationScheduleForAge(currentAge, false)
    .filter((occurrence) => occurrence.day <= currentAge);
  const completedKeys = getCompletedVaccinationScheduleKeys({
    batch,
    records,
    occurrences,
    currentAge,
    currentDate,
  });
  const shots = completedKeys.size;
  const total = occurrences.length;
  return { shots, total, percentage: total ? Math.round((shots / total) * 100) : 0 };
};


const FieldError = ({ id, message }) => message ? (
  <p id={id} className="mt-1 flex items-center gap-1 text-xs font-medium text-red-700" role="alert">
    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    {message}
  </p>
) : null;

const pigPrefetches = new Map();
const prefetchIndividualPigs = (batchId) => {
  if (!batchId) return;
  import('./BatchPigsScreen.jsx');
  const cacheKey = `prepapig:pigs:${getUserCacheKey()}:${batchId}`;
  if (localStorage.getItem(cacheKey)) return;
  if (pigPrefetches.has(batchId)) return;
  const request = fetch(`${API_BASE}/pigs/batch/${batchId}/pigs`, { headers: getAuthHeaders() })
    .then((res) => res.ok ? res.json() : null)
    .then((json) => {
      if (json?.success && Array.isArray(json.data)) {
        localStorage.setItem(cacheKey, JSON.stringify(json.data));
        localStorage.setItem(`prepapig:pig-batch:${getUserCacheKey()}:${batchId}`, JSON.stringify(json.batch || null));
      }
    })
    .catch(() => {})
    .finally(() => pigPrefetches.delete(batchId));
  pigPrefetches.set(batchId, request);
};

const getCachedDashboardBatches = () => {
  try {
    const cached = JSON.parse(localStorage.getItem(`prepapig:batches:${getUserCacheKey()}`) || 'null');
    if (Array.isArray(cached)) {
      const displayNames = buildBatchDisplayNames(cached);
      return cached.map((batch) => ({
        ...batch,
        name: displayNames.get(String(batch.id)) || 'Batch',
      }));
    }
    return [];
  } catch {
    return [];
  }
};
const getTodayDate = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

const getAcquisitionDateFromAge = (ageDays) => {
  const days = Number(ageDays);
  if (!Number.isFinite(days) || days < 0) return '';
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - Math.floor(days));
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

const getCurrentBatchDay = (batch) => {
  if (!batch) return 0;
  const acquiredValue = batch.date_acquired || batch.dateAcquired;
  if (!acquiredValue) return Number(batch.day) || 0;
  const [year, month, day] = String(acquiredValue).slice(0, 10).split('-').map(Number);
  if (![year, month, day].every(Number.isFinite)) return Number(batch.day) || 0;
  const acquired = new Date(year, month - 1, day);
  const today = new Date();
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return (Number(batch.age_on_acquisition ?? batch.ageOnAcquisition) || 0)
    + Math.max(0, Math.floor((todayStart - acquired) / (1000 * 60 * 60 * 24)));
};

// Calculate profit in pesos
const calculateProfit = (weight, pricePerKg, expenses) => {
  if (expenses === undefined || expenses === null) return null;
  if (!weight || !pricePerKg || weight === 0 || pricePerKg === 0) return 0;
  const revenue = weight * pricePerKg;
  const profit = revenue - expenses;
  return Math.round(profit);
};


// Calculate pig size based on age (day)

// Decode JWT to get user info
const getUserFromToken = () => {
  const token = localStorage.getItem('token');
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return {
      id: payload.id,
      email: payload.email,
      name: payload.name || payload.email,
    };
  } catch {
    return null;
  }
};

const getCachedBatchTotalWeights = () => {
  try {
    const cached = JSON.parse(localStorage.getItem(`prepapig:batch-total-weights:${getUserCacheKey()}`) || 'null');
    return cached && typeof cached === 'object' && !Array.isArray(cached) ? cached : {};
  } catch {
    return {};
  }
};

export default function DashboardScreen() {
  const confirm = useConfirmation();
  const navigate = useNavigate();

  const [batches, setBatches] = useState(getCachedDashboardBatches);
  const [batchTotalWeights, setBatchTotalWeights] = useState(getCachedBatchTotalWeights);
  const [loading, setLoading] = useState(() => getCachedDashboardBatches().length === 0);
  const [error, setError] = useState(null);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showAddBatch, setShowAddBatch] = useState(false);
  const [nextBatchId, setNextBatchId] = useState(null);
  const [batchIdLoading, setBatchIdLoading] = useState(false);
  const [batchIdError, setBatchIdError] = useState(null);
  const [batchIdRetry, setBatchIdRetry] = useState(0);
  const [isAddingBatch, setIsAddingBatch] = useState(false);
  const [showBreedOptions, setShowBreedOptions] = useState(false);
  const [batchFieldErrors, setBatchFieldErrors] = useState({});
  const [batchRegistrationNotice, setBatchRegistrationNotice] = useState(null);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [currentBatchIndex, setCurrentBatchIndex] = useState(0);
  const [ageTick, setAgeTick] = useState(0);
  const touchStartX = useRef(null);
  const touchStartY = useRef(null);
  const batchRenderFrame = useRef(null);
  const batchWeightFetchController = useRef(null);


  // Edit pig count state
  const [showEditPigModal, setShowEditPigModal] = useState(false);
  const [editBatchId, setEditBatchId] = useState(null);
  const [editPigCount, setEditPigCount] = useState('');

  const [notifications, setNotifications] = useState([]);
  const [isMarkingAllRead, setIsMarkingAllRead] = useState(false);
  const [notificationActionFeedback, setNotificationActionFeedback] = useState(null);
  const [vaccinationRecords, setVaccinationRecords] = useState(() => (
    readCache(`vaccination-records:${getUserCacheKey()}:all`) || []
  ));

  const [newBatch, setNewBatch] = useState({
    pig_count: '',
    breed: '',
    age_on_acquisition: '',
    start_weight: '',
    date_acquired: '',
    status: 'Active',
  });

  const currentBatch = batches[currentBatchIndex];
  const currentBatchDay = getCurrentBatchDay(currentBatch);
  const currentBatchWeightSummary = batchTotalWeights[String(currentBatch?.id)];
  const currentBatchTotalWeightKg = currentBatchWeightSummary === null || currentBatchWeightSummary === undefined
    ? null
    : Number(currentBatchWeightSummary);

  useEffect(() => {
    const timer = window.setInterval(() => setAgeTick(Date.now()), 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  void ageTick;

  const handleTouchStart = (event) => {
    touchStartX.current = event.touches[0]?.clientX ?? null;
    touchStartY.current = event.touches[0]?.clientY ?? null;
  };

  const handleTouchEnd = (event) => {
    if (touchStartX.current === null || touchStartY.current === null || batches.length < 2) return;
    const touch = event.changedTouches[0];
    const endX = touch?.clientX;
    const endY = touch?.clientY;
    const deltaX = endX - touchStartX.current;
    const deltaY = endY - touchStartY.current;
    touchStartX.current = null;
    touchStartY.current = null;
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY) || Math.abs(deltaX) < 50 || Math.abs(deltaX) <= Math.abs(deltaY)) return;
    setCurrentBatchIndex((previous) =>
      deltaX < 0
        ? (previous + 1) % batches.length
        : (previous - 1 + batches.length) % batches.length
    );
  };

  const handleTouchCancel = () => {
    touchStartX.current = null;
    touchStartY.current = null;
  };
  const user = getUserFromToken();

  // ---------- Fetch next Batch ID ----------
  useEffect(() => {
    if (!showAddBatch) return;
    const controller = new AbortController();
    let cancelled = false;
    setNextBatchId(null);
    setBatchIdError(null);
    setBatchIdLoading(true);
    const timeout = setTimeout(() => controller.abort(), 30000);
    const fetchNextBatchId = async () => {
      try {
        const response = await fetch(`${API_BASE}/pigs/next-id`, {
          method: 'GET',
          headers: getAuthHeaders(),
          cache: 'no-store',
          signal: controller.signal,
        });
        const json = await response.json().catch(() => ({}));
        if (!response.ok || !json.success || !json.data?.batch_code) {
          throw new Error(json.message || `Batch ID request failed (${response.status})`);
        }
        if (!cancelled) setNextBatchId(json.data);
      } catch (error) {
        if (!cancelled) {
          setNextBatchId(null);
          setBatchIdError(controller.signal.aborted ? 'Batch ID request timed out.' : error.message);
          console.error('Batch ID preview failed:', error);
        }
      } finally {
        clearTimeout(timeout);
        if (!cancelled) setBatchIdLoading(false);
      }
    };
    void fetchNextBatchId();
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [showAddBatch, user?.id, batchIdRetry]);

  const previewPigCount = Number(newBatch.pig_count);
  const previewPigPrefix = nextBatchId?.pig_id_prefix;
  const pigIdPreview = previewPigPrefix && Number.isInteger(previewPigCount) && previewPigCount >= 1 && previewPigCount <= 999
    ? previewPigCount === 1
      ? `${previewPigPrefix}-001`
      : `${previewPigPrefix}-001 — ${previewPigPrefix}-${String(previewPigCount).padStart(3, '0')}`
    : previewPigPrefix ? `${previewPigPrefix}-NNN` : 'PIG-BBB-NNN';

  // Match the existing feed-stage transitions: Super Biik through day 28,
  // Starter from day 29, Grower from day 71, and Finisher from day 106.
  const getFeedTypeForAge = (day) => {
    if (day <= 28) return 'super_biik';
    if (day <= 70) return 'starter';
    if (day <= 105) return 'grower';
    return 'finisher';
  };

  const getFeedTypeName = (feedType) => {
    const names = { starter: 'Starter', 'starter mash': 'Starter', grower: 'Grower', 'grower pellet': 'Grower', finisher: 'Finisher', 'super biik': 'Super Biik', super_biik: 'Super Biik', tmpbc5: 'Super Biik', 'hs-premium': 'Starter', 'hg-premium': 'Grower', hpspm: 'Finisher' };
    return names[String(feedType || '').toLowerCase()] || feedType;
  };

  const getFeedLevelPercentage = (day) => ({ super_biik: 25, starter: 50, grower: 75, finisher: 100 }[getFeedTypeForAge(day)]);

  const getDaysUntilFeedChange = (day) => {
    if (day < 29) return 29 - day;
    if (day < 71) return 71 - day;
    if (day < 106) return 106 - day;
    return null;
  };


  // ---------- Fetch notifications ----------
  const fetchNotifications = async () => {
    try {
      const res = await fetch(`${API_BASE}/notifications/all?limit=20`, { headers: getAuthHeaders() });
      const json = await res.json();
      if (!res.ok || !json.success || !Array.isArray(json.data)) {
        throw new Error(json.message || 'Failed to fetch notifications');
      }
      setNotifications(json.data);
      return json.data;
    } catch (err) {
      console.error('Error fetching notifications:', err);
      return null;
    }
  };

  // ---------- Mark all as read ----------
  const markAllAsRead = async () => {
    if (isMarkingAllRead) return;
    setIsMarkingAllRead(true);
    setNotificationActionFeedback(null);
    try {
      const response = await fetch(`${API_BASE}/notifications/read-all`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.message || 'Could not mark notifications as read');
      }

      const refreshedNotifications = await fetchNotifications();
      if (!refreshedNotifications) {
        throw new Error('The update could not be verified. Refresh notifications and try again.');
      }
      if (refreshedNotifications.some((notification) => !notification.is_read)) {
        throw new Error('Some notifications are still unread. Please try again.');
      }

      setNotificationActionFeedback({
        type: 'success',
        message: result.count > 0
          ? `Marked ${result.count} notification${result.count === 1 ? '' : 's'} as read.`
          : 'There were no unread notifications.',
      });
    } catch (err) {
      console.error('Error marking all as read:', err);
      setNotificationActionFeedback({
        type: 'error',
        message: err.message || 'Could not mark notifications as read. Please try again.',
      });
    } finally {
      setIsMarkingAllRead(false);
    }
  };

  // ---------- Fetch batches ----------
  const fetchBatchTotalWeights = async () => {
    batchWeightFetchController.current?.abort();
    const controller = new AbortController();
    batchWeightFetchController.current = controller;
    try {
      const response = await fetch(`${API_BASE}/reports/batch-weight-summary`, {
        headers: getAuthHeaders(),
        signal: controller.signal,
        cache: 'no-store',
      });
      const json = await response.json();
      if (!response.ok || !json.success || !Array.isArray(json.data)) {
        throw new Error(json.message || 'Total batch weights unavailable');
      }
      if (!controller.signal.aborted) {
        const nextWeights = Object.fromEntries(
          json.data.map((row) => [String(row.batch_id), row.total_weight_kg])
        );
        setBatchTotalWeights(nextWeights);
        try {
          localStorage.setItem(`prepapig:batch-total-weights:${getUserCacheKey()}`, JSON.stringify(nextWeights));
        } catch {
          // The in-memory summary remains usable when browser storage is full.
        }
      }
    } catch {
      // Keep the last successful owner-scoped summary visible if refresh fails.
    }
  };

  const fetchBatches = async () => {
    if (batches.length === 0) setLoading(true);
    setError(null);
    const cacheKey = `prepapig:batches:${user?.id || 'current'}`;
    let renderedCache = false;
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
      if (Array.isArray(cached) && cached.length > 0) {
        const savedPrice = Number(localStorage.getItem(`prepapig:${getUserCacheKey()}:selected-price-per-kg`));
        const cachedWithEstimate = cached.map((batch) => ({
          ...batch,
          feed: getFeedLevelPercentage(Number(batch.day) || 0),
          pricePerKg: Number(batch.pricePerKg) > 0
            ? batch.pricePerKg
            : savedPrice > 0
              ? savedPrice
              : DEFAULT_ESTIMATED_PRICE_PER_KG,
          expenses: batch.expenses ?? null,
        }));
        setCurrentBatchIndex(0);
        setBatches(cachedWithEstimate);
        setLoading(false);
        renderedCache = true;
      }
    } catch {
      localStorage.removeItem(cacheKey);
    }
    try {
      // Render the core batch data as soon as it arrives. Financial details are
      // supplementary and must not block the dashboard shell.
      const res = await fetch(`${API_BASE}/pigs/all?all=true`, { headers: getAuthHeaders() });
      if (!res.ok) throw new Error('Failed to fetch batches');
      const json = await res.json();
      if (json.success) {
        const activeRows = (json.data || []).filter((batch) => !batch.status || String(batch.status).toLowerCase() === 'active');
        const batchDisplayNames = buildBatchDisplayNames(json.data || []);
        const mapBatches = (financialByBatch = new Map()) => activeRows.map((batch) => {
          const ageAtAcquisition = Number(batch.age_on_acquisition) || 0;
          const day = getCurrentBatchDay(batch);
          const name = batchDisplayNames.get(String(batch.id)) || 'Batch';
          const growth = Math.min(100, Math.floor(day / 0.5));
          const vaccinationMetrics = getVaccinationMetrics(vaccinationRecords, batch);
          const health = 80;
          const feed = getFeedLevelPercentage(day);
          const savedPrice = Number(localStorage.getItem(`prepapig:${getUserCacheKey()}:selected-price-per-kg`));
          const recordedPrice = Number(batch.sale_price_per_kg);
          const financial = financialByBatch.get(batch.id);
          const estimatedPrice = recordedPrice > 0
            ? recordedPrice
            : savedPrice > 0
              ? savedPrice
              : DEFAULT_ESTIMATED_PRICE_PER_KG;
          return {
            id: batch.id,
            name,
            batch_code: batch.batch_code,
            pigCount: batch.pig_count || 0,
            breed: batch.breed || 'Unknown',
            ageOnAcquisition: ageAtAcquisition,
            date_acquired: batch.date_acquired,
            day,
            growth,
            vaccination: vaccinationMetrics.percentage,
            vaccinationShots: vaccinationMetrics.shots,
            vaccinationTotal: vaccinationMetrics.total,
            health,
            feed,
            weight: batch.current_weight || batch.start_weight || 0,
            recordedPricePerKg: recordedPrice > 0 ? recordedPrice : null,
            pricePerKg: estimatedPrice,
            expenses: financial?.total_expenses ?? null,
          };
        });

        const mapped = mapBatches();
        if (batchRenderFrame.current) cancelAnimationFrame(batchRenderFrame.current);
        setCurrentBatchIndex(0);
        setBatches(mapped.slice(0, 1));
        setLoading(false);
        renderedCache = true;
        localStorage.setItem(cacheKey, JSON.stringify(mapped));
        let nextBatchIndex = 1;
        const renderNextBatch = () => {
          if (nextBatchIndex >= mapped.length) return;
          const nextBatch = mapped[nextBatchIndex];
          nextBatchIndex += 1;
          setBatches((current) => [...current, nextBatch]);
          batchRenderFrame.current = requestAnimationFrame(renderNextBatch);
        };
        batchRenderFrame.current = requestAnimationFrame(renderNextBatch);

        // Load financial summaries after the dashboard is already usable.
        fetch(`${API_BASE}/pigs/financial-summary`, { headers: getAuthHeaders() })
          .then((financialRes) => (financialRes.ok ? financialRes.json() : { data: [] }))
          .then((financialJson) => {
            const financialByBatch = new Map((financialJson.data || []).map((item) => [item.batch_id, item]));
            const enriched = mapBatches(financialByBatch);
            localStorage.setItem(cacheKey, JSON.stringify(enriched));
            setBatches(enriched);
          })
          .catch(() => {
            // Financial details are optional; keep the already-rendered batches.
          });
      } else {
        throw new Error(json.message || 'Unknown error');
      }
    } catch (err) {
      console.error('Error fetching batches:', err);
      setError(err.message);
      if (!renderedCache) setBatches([]);
    } finally {
      if (!renderedCache) setLoading(false);
    }
  };

  // ---------- Delete batch ----------
  const handleDeleteBatch = async (batchId, batchName) => {
    if (!await confirm({ title: 'Delete batch?', message: `Are you sure you want to delete "${batchName}"? This will also delete all its pigs.`, confirmLabel: 'Delete batch', destructive: true })) return;
    try {
      const res = await fetch(`${API_BASE}/pigs/${batchId}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (!res.ok) throw new Error('Failed to delete batch');
      const json = await res.json();
      if (json.success) {
        await fetchBatches();
        if (currentBatchIndex >= batches.length - 1 && currentBatchIndex > 0) {
          setCurrentBatchIndex(currentBatchIndex - 1);
        } else if (batches.length === 1) {
          setCurrentBatchIndex(0);
        }
      } else {
        throw new Error(json.message || 'Unknown error');
      }
    } catch (err) {
      alert('Error deleting batch: ' + err.message);
    }
  };

  // ---------- Open edit pig modal ----------
  const handleOpenEditPig = (batchId, currentCount) => {
    setEditBatchId(batchId);
    setEditPigCount(String(currentCount));
    setShowEditPigModal(true);
  };

  // ---------- Update pig count ----------
  const handleUpdatePigCount = async () => {
    const newCount = parseInt(editPigCount);
    if (isNaN(newCount) || newCount < 0) {
      alert('Please enter a valid number');
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/pigs/${editBatchId}`, {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({ pig_count: newCount }),
      });
      if (!res.ok) throw new Error('Failed to update pig count');
      const json = await res.json();
      if (json.success) {
        await fetchBatches();
        void fetchBatchTotalWeights();
        setShowEditPigModal(false);
        setEditBatchId(null);
        setEditPigCount('');
      } else {
        throw new Error(json.message || 'Unknown error');
      }
    } catch (err) {
      alert('Error updating pig count: ' + err.message);
    }
  };

  // ---------- Load data ----------
  useEffect(() => {
    void fetchBatchTotalWeights();
    fetchBatches();
    const fetchVaccinationRecords = async () => {
      try {
        const response = await fetch(`${API_BASE}/vaccinations/all?all=true`, { headers: getAuthHeaders() });
        if (!response.ok) return;
        const json = await response.json();
        if (!json.success || !Array.isArray(json.data)) return;
        setVaccinationRecords(json.data);
        writeCache(`vaccination-records:${getUserCacheKey()}:all`, json.data);
      } catch {
        // Cached vaccination records remain usable when the refresh is unavailable.
      }
    };
    void fetchVaccinationRecords();
    return () => {
      if (batchRenderFrame.current) cancelAnimationFrame(batchRenderFrame.current);
      batchWeightFetchController.current?.abort();
    };
  }, []);

  useEffect(() => {
    setBatches((current) => current.map((batch) => {
      const vaccinationMetrics = getVaccinationMetrics(vaccinationRecords, batch);
      return {
        ...batch,
        vaccination: vaccinationMetrics.percentage,
        vaccinationShots: vaccinationMetrics.shots,
        vaccinationTotal: vaccinationMetrics.total,
      };
    }));
  }, [vaccinationRecords]);

  useEffect(() => {
    return subscribeToFinancialDataChanges(() => {
      void fetchBatchTotalWeights();
      void fetchBatches();
    });
  }, []);

  useEffect(() => {
    const applySelectedPrice = (event) => {
      const selectedPrice = Number(event.detail?.pricePerKg);
      if (!Number.isFinite(selectedPrice) || selectedPrice <= 0) return;
      setBatches((current) => current.map((batch) => ({
        ...batch,
        pricePerKg: Number(batch.recordedPricePerKg) > 0
          ? batch.recordedPricePerKg
          : selectedPrice,
      })));
    };

    window.addEventListener('prepapig:price-selection-changed', applySelectedPrice);
    return () => window.removeEventListener('prepapig:price-selection-changed', applySelectedPrice);
  }, []);

  // ---------- Logout ----------
  const handleLogout = () => {
    localStorage.removeItem('token');
    window.location.href = '/';
  };


  // ---------- Handle adding a batch ----------
  const validateBatchFields = () => {
    const errors = {};
    const pigCountText = String(newBatch.pig_count).trim();
    const pigCount = Number(pigCountText);
    if (!pigCountText) errors.pig_count = 'Number of pigs is required';
    else if (!Number.isSafeInteger(pigCount) || pigCount < 0 || pigCount > 999) {
      errors.pig_count = 'Enter a whole number from 0 to 999 for the Pig ID format';
    }
    if (!String(newBatch.breed).trim()) errors.breed = 'Breed is required';
    if (newBatch.age_on_acquisition === '') errors.age_on_acquisition = 'Pig age is required';
    if (!String(newBatch.start_weight).trim()) errors.start_weight = 'Start weight is required';
    setBatchFieldErrors(errors);
    return errors;
  };

  const handleAddBatch = async () => {
    if (Object.keys(validateBatchFields()).length > 0) return;

    const dateAcquired = newBatch.date_acquired || getTodayDate();

    setIsAddingBatch(true);
    try {
      const res = await fetch(`${API_BASE}/pigs/create`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          pig_count: parseInt(newBatch.pig_count),
          breed: newBatch.breed || 'Unknown',
          start_weight: parseFloat(newBatch.start_weight),
          current_weight: parseFloat(newBatch.start_weight),
          // The entered age is represented by the derived acquisition date, so
          // elapsed days are counted once instead of being added twice.
          age_on_acquisition: 0,
          date_acquired: dateAcquired,
          status: 'Active',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.message || json.details || `Failed to create batch (${res.status})`);
      }
      if (json.success) {
        const createdBatch = json.data;
        const generatedPigIds = Array.isArray(createdBatch?.pig_identifiers) ? createdBatch.pig_identifiers : [];
        setBatchRegistrationNotice(json.queued
          ? { pending: true }
          : generatedPigIds.length > 0
            ? { first: generatedPigIds[0], last: generatedPigIds[generatedPigIds.length - 1], count: generatedPigIds.length }
            : null);
        if (createdBatch?.id) {
          const createdDay = getCurrentBatchDay(createdBatch);
          const savedPrice = Number(localStorage.getItem(`prepapig:${getUserCacheKey()}:selected-price-per-kg`));
          const recordedPrice = Number(createdBatch.sale_price_per_kg);
          const dashboardBatch = {
            id: createdBatch.id,
            name: createdBatch.batch_code || 'Batch',
            batch_code: createdBatch.batch_code,
            pigCount: createdBatch.pig_count || 0,
            breed: createdBatch.breed || 'Unknown',
            ageOnAcquisition: Number(createdBatch.age_on_acquisition) || 0,
            date_acquired: createdBatch.date_acquired,
            day: createdDay,
            growth: Math.min(100, Math.floor(createdDay / 0.5)),
            vaccination: 0,
            vaccinationShots: 0,
            vaccinationTotal: 0,
            health: 80,
            feed: getFeedLevelPercentage(createdDay),
            weight: createdBatch.current_weight || createdBatch.start_weight || 0,
            recordedPricePerKg: recordedPrice > 0 ? recordedPrice : null,
            pricePerKg: recordedPrice > 0 ? recordedPrice : savedPrice > 0 ? savedPrice : DEFAULT_ESTIMATED_PRICE_PER_KG,
            expenses: null,
          };
          setBatches((current) => {
            const next = [dashboardBatch, ...current.filter((batch) => String(batch.id) !== String(dashboardBatch.id))];
            localStorage.setItem(`prepapig:batches:${user?.id || 'current'}`, JSON.stringify(next));
            return next;
          });
          setCurrentBatchIndex(0);
          if (!json.queued) void fetchBatchTotalWeights();
        }
        setShowAddBatch(false);
        setShowBreedOptions(false);
        setBatchFieldErrors({});
        setNewBatch({ pig_count: '', breed: '', age_on_acquisition: '', start_weight: '', date_acquired: '', status: 'Active' });
      } else {
        throw new Error(json.message || 'Unknown error');
      }
    } catch (err) {
      alert('Error adding batch: ' + err.message);
    } finally {
      setIsAddingBatch(false);
    }
  };


  // ---------- Notification style helper ----------
  const getNotificationStyle = (type) => {
    switch (type) {
      case 'vaccination':
        return { icon: Syringe, bg: 'bg-blue-100/80', color: 'text-blue-700' };
      case 'vaccination_reminder':
        return { icon: CalendarClock, bg: 'bg-yellow-100/80', color: 'text-amber-700' };
      case 'vaccination_overdue':
        return { icon: AlertTriangle, bg: 'bg-red-100/80', color: 'text-red-700' };
      case 'feed_reminder':
      case 'feed_delayed':
      case 'feed_stage_change':
        return { icon: Wheat, bg: 'bg-green-100/80', color: 'text-green-700' };
      case 'feed':
        return { icon: Wheat, bg: 'bg-green-100/80', color: 'text-green-700' };
      default:
        return { icon: Bell, bg: 'bg-gray-100/80', color: 'text-gray-600' };
    }
  };

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  return (
    <div className="dashboard-screen mobile-screen-shell w-full relative overflow-hidden flex flex-col text-gray-900">
      <div className="absolute inset-0">
        <img src={backgroundImage} alt="Farm Background" className="w-full h-full object-cover saturate-[0.65] brightness-[0.9] blur-[2px]" />
      </div>
      <div className="absolute inset-0 bg-gradient-to-br from-[#F4F7F5]/80 via-[#EDF3EF]/72 to-[#DCE9E1]/76" />

      <div className="mobile-screen-layer relative z-10 flex flex-col flex-1 min-h-0">
        <aside className="dashboard-desktop-sidebar" aria-label="Farm navigation">
          <div className="dashboard-sidebar-brand">
            <div className="dashboard-sidebar-logo"><img src="/prepapig-logo.png" alt="PrepAPig logo" /></div>
            <div><strong className="brand-wordmark">Prep<span>AP</span>ig</strong><small>FARM OS</small></div>
          </div>
          <p className="dashboard-sidebar-label">Workspace</p>
          <nav className="dashboard-sidebar-nav">
            <button className="active" onClick={() => navigate('/dashboard')}><Home size={19} /> Overview <span>•</span></button>
            <button onClick={() => navigate('/feeds')}><Wheat size={19} /> Feed inventory</button>
            <button onClick={() => navigate('/vaccination')}><Syringe size={19} /> Vaccinations</button>
            <button onClick={() => navigate('/reports')}><ChartNoAxesCombined size={19} /> Farm reports</button>
          </nav>
          <div className="dashboard-sidebar-footer">
            <button className="dashboard-sidebar-user" onClick={() => window.dispatchEvent(new CustomEvent('prepapig:logout'))}>
              <span className="dashboard-sidebar-avatar">{(user?.name || 'U').slice(0, 2).toUpperCase()}</span>
              <span><strong>{user?.name || 'Farm manager'}</strong><small>Farm Manager Account</small></span>
              <LogOut size={17} />
            </button>
          </div>
        </aside>
        {/* Header */}
        <div className="dashboard-header px-4 md:px-8 lg:px-12 pt-5 pb-4">
          <div className="flex items-center justify-between">
            <div className="lg:hidden">
              <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.18em] text-[#777D8D]">PrepAPig farm center</p>
              <h1 className="text-2xl font-extrabold tracking-[-0.04em] text-[#252838] sm:text-3xl">Good morning, {user?.name && !user.name.includes('@') ? user.name.split(' ')[0] : 'Farm Manager'}.</h1>
            </div>
            <div className="dashboard-header-actions ml-auto flex items-center gap-2">
              <button onClick={() => setShowAddBatch(true)} className="hidden sm:flex items-center gap-2 rounded-2xl bg-[#ff2f72] px-4 py-2.5 text-xs font-bold text-white shadow-lg shadow-[#ff2f72]/25 transition hover:-translate-y-0.5">
                <Plus className="w-4 h-4" /> Add batch
              </button>
              <button
                onClick={() => {
                  const opening = !showNotifications;
                  setShowNotifications(opening);
                  if (opening) {
                    setNotificationActionFeedback(null);
                    void fetchNotifications();
                  }
                }}
                className="w-11 h-11 rounded-2xl bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-lg transition-all relative"
              >
                <Bell className="w-4 h-4 text-gray-700" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 rounded-full text-white text-[10px] font-bold flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </button>
              <button
                onClick={() => setShowProfileModal(true)}
                className="dashboard-profile-button w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
              >
                <span className="text-pink-500 text-sm">👤</span>
              </button>
            </div>
          </div>
        </div>

        {/* Content */}
        <div
          className="dashboard-page-content dashboard-bento-layout flex-1 overflow-y-auto mobile-page-content px-4 md:px-8 lg:px-12 pb-24"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchCancel}
        >
          {batchRegistrationNotice && (
            <div role="status" className="col-span-full mb-3 rounded-xl border border-emerald-700/20 bg-emerald-50/90 px-4 py-3 text-sm text-emerald-950 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <p className="m-0">
                  {batchRegistrationNotice.pending ? (
                    'Batch saved offline. Pig IDs will appear after sync.'
                  ) : (
                    <>
                      Pig IDs assigned: <span className="pig-identifier-display">{batchRegistrationNotice.first}</span>
                      {batchRegistrationNotice.count > 1 && <> – <span className="pig-identifier-display">{batchRegistrationNotice.last}</span></>}
                      {' '}({batchRegistrationNotice.count} pigs). Open individual pigs to view each ID.
                    </>
                  )}
                </p>
                <button type="button" aria-label="Dismiss Pig ID registration notice" onClick={() => setBatchRegistrationNotice(null)} className="shrink-0 rounded p-1 hover:bg-emerald-100">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}
          {!loading && batches.length === 0 && (
            <div className="col-span-full row-span-full flex min-h-[55vh] w-full items-center justify-center py-8 lg:min-h-0">
              <section
                aria-labelledby="empty-batches-title"
                className="w-full max-w-lg rounded-[2rem] border border-white/70 bg-white/75 p-7 text-center shadow-[0_24px_80px_-28px_rgba(15,23,42,0.4)] backdrop-blur-xl sm:p-10"
              >
                <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border border-emerald-100 bg-emerald-50 text-emerald-700 shadow-inner">
                  <PiggyBank className="h-8 w-8" aria-hidden="true" />
                </div>
                <p className="mb-2 text-xs font-bold uppercase tracking-[0.18em] text-emerald-800">
                  Batch management
                </p>
                <h2 id="empty-batches-title" className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
                  {error ? 'We couldn’t load your batches' : 'No pig batches yet'}
                </h2>
                <p className="mx-auto mt-3 max-w-sm text-sm leading-6 text-slate-600 sm:text-base">
                  {error
                    ? 'There was a problem retrieving your pig batches. You can still add a batch from the button in the upper-right corner.'
                    : 'There are currently no pig batches available. Would you like to add a batch?'}
                </p>
                {error && (
                  <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">
                    {error}
                  </p>
                )}
              </section>
            </div>
          )}
          {batches.length > 0 && currentBatch && (
            <>
              <>
              <div className="dashboard-batch-hero relative col-span-full mb-1 min-h-[250px] overflow-hidden rounded-[24px] border border-white/45 bg-white/25 p-5 shadow-[0_16px_40px_rgba(31,64,49,0.13)] backdrop-blur-xl md:min-h-[300px]">
                <button
                  type="button"
                  onClick={() => handleDeleteBatch(currentBatch.id, currentBatch.name)}
                  aria-label={`Delete ${currentBatch.name}`}
                  title="Delete batch"
                  className="absolute right-4 top-4 z-20 grid h-9 w-9 place-items-center rounded-xl bg-red-100/70 text-red-600 shadow-sm transition hover:bg-red-200/80"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
                <div className="relative z-10 max-w-[58%]">
                  <p className="mb-2 text-xs font-bold uppercase tracking-[0.14em] text-[#777D8D]">Current batch</p>
                  <h2 className="text-3xl font-extrabold tracking-[-0.05em] text-[#252838] sm:text-4xl">{currentBatch.name}</h2>
                  <button onClick={() => navigate(`/batch/${currentBatch.id}/pigs`)} onPointerEnter={() => prefetchIndividualPigs(currentBatch.id)} onFocus={() => prefetchIndividualPigs(currentBatch.id)} onTouchStart={() => prefetchIndividualPigs(currentBatch.id)} className="mt-5 inline-flex items-center gap-2 rounded-2xl bg-[#ff2f72] px-4 py-2.5 text-xs font-bold text-white shadow-lg shadow-[#ff2f72]/25 transition hover:-translate-y-0.5">
                    <PiggyBank className="w-4 h-4" /> View individual pigs
                  </button>
                </div>
                <img src={getPigImageForBreed(currentBatch?.breed)} alt="Pig character" className="absolute -bottom-8 -right-10 h-[112%] w-[68%] object-contain drop-shadow-[0_18px_16px_rgba(72,74,90,0.18)]" />
                <div className="absolute bottom-5 left-5 flex gap-2">
                  <button onClick={() => setCurrentBatchIndex((index) => (index - 1 + batches.length) % batches.length)} aria-label="Previous batch" className="grid h-9 w-9 place-items-center rounded-xl bg-white/35 text-[#555B6E] shadow-sm">‹</button>
                  <button onClick={() => setCurrentBatchIndex((index) => (index + 1) % batches.length)} aria-label="Next batch" className="grid h-9 w-9 place-items-center rounded-xl bg-white/35 text-[#555B6E] shadow-sm">›</button>
                </div>
              </div>
              <div
                key={currentBatch.id}
                className="dashboard-summary-grid grid grid-cols-2 gap-3 mb-4"
              >
                <div className="dashboard-card dashboard-primary-metric dashboard-estimate-metric dashboard-primary-metric--estimate min-w-0 overflow-hidden flex flex-col justify-center rounded-2xl p-3 text-left">
                  <div className="dashboard-primary-metric-label"><ChartNoAxesCombined aria-hidden="true" /> Net Batch Estimate</div>
                  <div className="dashboard-primary-metric-value">
                    {Number.isFinite(currentBatchTotalWeightKg)
                      && currentBatchTotalWeightKg >= 0
                      && currentBatch?.pricePerKg > 0
                      && currentBatch?.expenses !== null
                      && currentBatch?.expenses !== undefined
                      && Number.isFinite(Number(currentBatch.expenses))
                      ? formatCurrency(currentBatchTotalWeightKg * currentBatch.pricePerKg - Number(currentBatch.expenses))
                      : '—'}
                  </div>
                  {currentBatch?.expenses === null || currentBatch?.expenses === undefined ? (
                    <div className="dashboard-primary-metric-note">Net estimate unavailable until recorded cost data is complete.</div>
                  ) : null}
                </div>
                <div className="dashboard-card dashboard-primary-metric dashboard-primary-metric--count min-w-0 overflow-hidden flex flex-col justify-center rounded-2xl p-3 text-left">
                  <div className="dashboard-primary-metric-label">Pigs in Batch</div>
                  <div className="dashboard-primary-metric-value">{currentBatch.pigCount ?? 0}</div>
                </div>
                <div className="dashboard-card dashboard-primary-metric dashboard-primary-metric--age min-w-0 overflow-hidden flex flex-col justify-center rounded-2xl p-3 text-left">
                  <div className="dashboard-primary-metric-label">Pig Age</div>
                  <div className="dashboard-primary-metric-value dashboard-primary-metric-value--age"><span className="dashboard-primary-metric-prefix">Day</span><span>{currentBatchDay}</span></div>
                </div>
              </div>
              </>

              <>
                <div
                  key={`progress-${currentBatch.id}`}




                  className="dashboard-progress-stack grid grid-cols-2 lg:grid-cols-5 gap-2 sm:gap-4 mb-4"
                >
                  {/* Breed */}
                  <div className="dashboard-card flex min-h-[150px] min-w-0 flex-col items-center justify-center rounded-2xl p-2 text-center sm:p-3">
                    <div className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-[#ff2f72]/10 sm:h-24 sm:w-24">
                      <Tag className="h-8 w-8 text-[#ff2f72]" aria-hidden="true" />
                    </div>
                    <div className="mt-2 text-[10px] font-bold uppercase tracking-[0.06em] text-[#555B6E]">Breed</div>
                    <div className="max-w-full truncate text-[10px] font-semibold text-[#ad1457]" title={currentBatch.breed && currentBatch.breed !== 'Unknown' ? currentBatch.breed : 'Not recorded'}>
                      {currentBatch.breed && currentBatch.breed !== 'Unknown' ? currentBatch.breed : 'Not recorded'}
                    </div>
                  </div>

                  {/* Vaccination */}
                  <div className="dashboard-card flex min-h-[150px] flex-col items-center justify-center rounded-2xl p-2 text-center sm:p-3">
                    <div className="relative mx-auto h-20 w-20 sm:h-24 sm:w-24">
                      <svg className="h-full w-full -rotate-90" viewBox="0 0 96 96" aria-hidden="true">
                        <circle cx="48" cy="48" r="38" fill="none" stroke="rgba(85,91,110,0.14)" strokeWidth="9" />
                        <circle cx="48" cy="48" r="38" fill="none" stroke="#ff2f72" strokeWidth="9" strokeLinecap="round" strokeDasharray={2 * Math.PI * 38} strokeDashoffset={(2 * Math.PI * 38) - ((currentBatch.vaccination / 100) * 2 * Math.PI * 38)} />
                      </svg>
                      <span className="absolute inset-0 grid place-items-center text-sm font-extrabold text-[#252838]">{currentBatch.vaccination}%</span>
                    </div>
                    <div className="mt-2 text-[10px] font-bold uppercase tracking-[0.06em] text-[#555B6E]">Vaccination</div>
                    <div className="text-[10px] text-blue-600">{currentBatch.vaccinationShots ?? 0}/{currentBatch.vaccinationTotal ?? 0} scheduled doses</div>
                  </div>

                  {/* Avg Weight */}
                  <div className="dashboard-card flex min-h-[150px] flex-col items-center justify-center rounded-2xl p-2 text-center sm:p-3">
                    {(() => {
                      // pig_batches.current_weight stores the batch's current average pig weight.
                      const avgWeight = Number(currentBatch.weight) || 0;
                      const targetWeight = currentBatchDay <= 21 ? 30 : currentBatchDay <= 49 ? 60 : 90;
                      const weightProgress = Math.min(100, (avgWeight / targetWeight) * 100);
                      const circumference = 2 * Math.PI * 38;
                      return <>
                        <div className="relative mx-auto h-20 w-20 sm:h-24 sm:w-24">
                          <svg className="h-full w-full -rotate-90" viewBox="0 0 96 96" aria-hidden="true">
                            <circle cx="48" cy="48" r="38" fill="none" stroke="rgba(85,91,110,0.14)" strokeWidth="9" />
                            <circle cx="48" cy="48" r="38" fill="none" stroke="#00A896" strokeWidth="9" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={circumference - ((weightProgress / 100) * circumference)} />
                          </svg>
                          <span className="absolute inset-0 grid place-items-center text-sm font-extrabold text-[#252838]">{Math.round(avgWeight)} kg</span>
                        </div>
                        <div className="mt-2 text-[10px] font-bold uppercase tracking-[0.06em] text-[#555B6E]">Avg Weight</div>
                        <div className="text-[10px] text-teal-700">{Math.round(weightProgress)}% of target</div>
                      </>;
                    })()}
                  </div>

                  {/* Feed Level */}
                  <div className="dashboard-card flex min-h-[150px] flex-col items-center justify-center rounded-2xl p-2 text-center sm:p-3">
                    <div className="relative mx-auto h-20 w-20 sm:h-24 sm:w-24">
                      <svg className="h-full w-full -rotate-90" viewBox="0 0 96 96" aria-hidden="true">
                        <circle cx="48" cy="48" r="38" fill="none" stroke="rgba(85,91,110,0.14)" strokeWidth="9" />
                        <circle cx="48" cy="48" r="38" fill="none" stroke="#E39A39" strokeWidth="9" strokeLinecap="round" strokeDasharray={2 * Math.PI * 38} strokeDashoffset={(2 * Math.PI * 38) - ((Math.min(100, Math.max(0, getFeedLevelPercentage(currentBatchDay))) / 100) * 2 * Math.PI * 38)} />
                      </svg>
                      <span className="absolute inset-0 grid place-items-center text-sm font-extrabold text-[#252838]">{getFeedLevelPercentage(currentBatchDay)}%</span>
                    </div>
                    <div className="mt-2 text-[10px] font-bold uppercase tracking-[0.06em] text-[#555B6E]">Feed Level</div>
                    <div className="truncate text-[10px] text-orange-700">{getFeedTypeName(getFeedTypeForAge(currentBatchDay))}</div>
                  </div>
                </div>
              </>

              {/* Pig Character */}
              <div className="hidden dashboard-pig-hero flex items-center justify-center py-8 mb-4 relative min-h-[200px] md:min-h-[240px] lg:min-h-[288px]">
                <>
                  <div
                    key={currentBatch.id}









                    className="relative w-64 h-48 md:w-80 md:h-60 lg:w-96 lg:h-72 cursor-grab active:cursor-grabbing"
                  >
                    <img
                      src={getPigImageForBreed(currentBatch?.breed)}
                      alt="Pig Character"
                      className="w-full h-full object-cover pointer-events-none pig-head-tilt"


                    />
                  </div>
                </>

                <div className="absolute bottom-0 left-1/2 -translate-x-1/2 flex gap-2">
                  {batches.map((batch, index) => (
                    <button
                      key={batch.id}
                      onClick={() => {
                        setCurrentBatchIndex(index);
                      }}
                      className={`w-2 h-2 rounded-full transition-all ${
                        index === currentBatchIndex ? 'bg-white w-6 shadow-lg' : 'bg-white/40'
                      }`}
                    />
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Floating Add Button */}
        <button
          onClick={() => setShowAddBatch(true)}
          className="floating-action-button w-14 h-14 bg-gradient-to-br from-green-500 to-green-600 rounded-full flex items-center justify-center shadow-[8px_8px_16px_rgba(0,0,0,0.3),-8px_-8px_16px_rgba(255,255,255,0.1)] active:shadow-[inset_4px_4px_8px_rgba(0,0,0,0.3),inset_-4px_-4px_8px_rgba(255,255,255,0.1)] transition-all z-40"
        >
          <Plus className="w-7 h-7 text-white" />
        </button>

        {/* Add Batch Modal */}
        {showAddBatch && (
          <div className="add-batch-modal-overlay fixed inset-0 z-[60] flex items-center justify-center responsive-modal-overlay bg-black/50 backdrop-blur-sm p-4">
            <div className="add-batch-modal input-modal responsive-modal bg-white/30 backdrop-blur-xl border border-white/40 rounded-3xl shadow-2xl w-full max-w-sm md:max-w-md lg:max-w-lg max-h-[80vh] overflow-y-auto">
              <div className="add-batch-modal-header flex items-center justify-between p-5 border-b border-white/30">
                <div>
                  <h2 className="add-batch-modal-title text-xl font-bold text-gray-950">Add New Batch</h2>
                  <p className="text-sm text-gray-700 mt-1">Enter the starting details for your pigs.</p>
                </div>
                <button
                  onClick={() => {
                    setShowAddBatch(false);
                    setShowBreedOptions(false);
                    setBatchFieldErrors({});
                    setNewBatch({
                      pig_count: '',
                      breed: '',
                      age_on_acquisition: '',
                      start_weight: '',
                      date_acquired: '',
                      status: 'Active',
                    });
                  }}
                  className="w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
                >
                  <X className="w-4 h-4 text-gray-700" />
                </button>
              </div>

              <div className="add-batch-modal-content p-5 space-y-4">
                <div>
  <label className="block text-sm font-semibold text-gray-800 mb-2">
    Batch ID
  </label>

  <input
    type="text"
    readOnly
    value={
      batchIdLoading
        ? 'Loading...'
        : nextBatchId?.batch_code || 'Assigned upon saving'
    }
    className="w-full px-4 py-3 rounded-xl bg-white/70 text-gray-900 font-semibold cursor-not-allowed"
  />

  <p className="text-xs text-gray-700 mt-2">
    Preview only. Final Batch ID is confirmed upon registration.
  </p>
  {batchIdError && (
    <div className="mt-2 text-xs text-red-700" role="status">
      {batchIdError}{' '}
      <button type="button" className="font-semibold underline" onClick={() => setBatchIdRetry(n => n + 1)}>Retry</button>
    </div>
  )}
</div>

                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">
                    Number of Pigs <span className="text-red-700" aria-hidden="true">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      min="0"
                      max="999"
                      step="1"
                      value={newBatch.pig_count}
                      onChange={(e) => {
                        setNewBatch({ ...newBatch, pig_count: e.target.value });
                        setBatchFieldErrors((current) => ({ ...current, pig_count: '' }));
                      }}
                      placeholder="12"
                      aria-required="true"
                      aria-invalid={Boolean(batchFieldErrors.pig_count)}
                      aria-describedby={batchFieldErrors.pig_count ? 'pig-count-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${batchFieldErrors.pig_count ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    />
                    {batchFieldErrors.pig_count && <AlertTriangle className="absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <FieldError id="pig-count-error" message={batchFieldErrors.pig_count} />
                  <div className="mt-2 rounded-xl border border-white/40 bg-white/25 px-3 py-2">
                    <p className="m-0 text-xs font-semibold text-gray-700">Pig ID Preview</p>
                    <p className="m-0 pig-identifier-display">{pigIdPreview}</p>
                    <p className="m-0 mt-1 text-xs text-gray-600">Final Pig IDs are assigned automatically upon registration.</p>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">
                    Breed <span className="text-red-700" aria-hidden="true">*</span>
                  </label>
                  <div className="relative">
                    <button
                      type="button"
                      aria-haspopup="listbox"
                      aria-expanded={showBreedOptions}
                      aria-required="true"
                      aria-invalid={Boolean(batchFieldErrors.breed)}
                      aria-describedby={batchFieldErrors.breed ? 'breed-error' : undefined}
                      onClick={() => setShowBreedOptions((open) => !open)}
                      className={`add-batch-breed-select w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 text-left focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${batchFieldErrors.breed ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    >
                      {newBatch.breed || 'Select breed...'}
                    </button>
                    {batchFieldErrors.breed && <AlertTriangle className="absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                    {showBreedOptions && (
                      <div className="add-batch-breed-options absolute left-0 right-0 top-full mt-2 z-30 rounded-xl p-1" role="listbox" aria-label="Breed options">
                        <button
                          type="button"
                          role="option"
                          aria-selected={!newBatch.breed}
                          onClick={() => {
                            setNewBatch((current) => ({ ...current, breed: '' }));
                            setBatchFieldErrors((current) => ({ ...current, breed: '' }));
                            setShowBreedOptions(false);
                          }}
                          className="add-batch-breed-option w-full text-left px-3 py-2 rounded-lg text-sm"
                        >
                          Select breed...
                        </button>
                        {PIG_BREEDS.map((breed) => (
                          <button
                            type="button"
                            role="option"
                            aria-selected={newBatch.breed === breed}
                            key={breed}
                            onClick={() => {
                              setNewBatch((current) => ({ ...current, breed }));
                              setBatchFieldErrors((current) => ({ ...current, breed: '' }));
                              setShowBreedOptions(false);
                            }}
                            className="add-batch-breed-option w-full text-left px-3 py-2 rounded-lg text-sm"
                          >
                            {breed}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <FieldError id="breed-error" message={batchFieldErrors.breed} />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">
                    Pig Age / days since acquisition <span className="text-red-700" aria-hidden="true">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      min="0"
                      value={newBatch.age_on_acquisition}
                      onChange={(e) => {
                        const age = e.target.value;
                        setNewBatch((current) => ({
                          ...current,
                          age_on_acquisition: age,
                          date_acquired: age === '' ? '' : getAcquisitionDateFromAge(age),
                        }));
                        setBatchFieldErrors((current) => ({ ...current, age_on_acquisition: '' }));
                      }}
                      placeholder="e.g. 30"
                      aria-required="true"
                      aria-invalid={Boolean(batchFieldErrors.age_on_acquisition)}
                      aria-describedby={batchFieldErrors.age_on_acquisition ? 'age-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${batchFieldErrors.age_on_acquisition ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    />
                    {batchFieldErrors.age_on_acquisition && <AlertTriangle className="absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <FieldError id="age-error" message={batchFieldErrors.age_on_acquisition} />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">
                    Average Starting Weight per Pig (kg) <span className="text-red-700" aria-hidden="true">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      value={newBatch.start_weight}
                      onChange={(e) => {
                        setNewBatch({ ...newBatch, start_weight: e.target.value });
                        setBatchFieldErrors((current) => ({ ...current, start_weight: '' }));
                      }}
                      placeholder="15"
                      step="0.1"
                      aria-required="true"
                      aria-invalid={Boolean(batchFieldErrors.start_weight)}
                      aria-describedby={batchFieldErrors.start_weight ? 'start-weight-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${batchFieldErrors.start_weight ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    />
                    {batchFieldErrors.start_weight && <AlertTriangle className="absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <FieldError id="start-weight-error" message={batchFieldErrors.start_weight} />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">
                    Date Acquired
                  </label>
                  <input
                    type="date"
                    value={newBatch.date_acquired}
                    readOnly
                    aria-describedby="date-acquired-help"
                    className="w-full px-4 py-3 rounded-xl bg-white/55 backdrop-blur-lg border border-white/70 text-gray-950 font-semibold focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all"
                  />
                  <p id="date-acquired-help" className="text-xs text-gray-700 mt-2">
                    Calculated by subtracting the entered age in days from today.
                  </p>
                </div>

                <button
                  onClick={handleAddBatch}
                  disabled={isAddingBatch}
                  className="input-modal-submit w-full bg-gradient-to-r from-green-500 to-green-600 text-white font-bold py-4 rounded-xl shadow-lg active:scale-95 transition-transform disabled:cursor-wait disabled:opacity-70"
                >
                  {isAddingBatch ? 'Saving batch…' : 'Add Batch'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Edit Pig Count Modal */}
        {showEditPigModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center responsive-modal-overlay bg-black/50 backdrop-blur-sm p-4">
            <div className="input-modal responsive-modal bg-white/30 backdrop-blur-xl border border-white/40 rounded-3xl shadow-2xl w-full max-w-sm md:max-w-md lg:max-w-lg max-h-[80vh] overflow-y-auto">
              <div className="flex items-center justify-between p-5 border-b border-white/30">
                <h2 className="text-lg font-bold text-gray-900">Edit Pig Count</h2>
                <button
                  onClick={() => {
                    setShowEditPigModal(false);
                    setEditBatchId(null);
                    setEditPigCount('');
                  }}
                  className="w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
                >
                  <X className="w-4 h-4 text-gray-700" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">
                    Number of Pigs
                  </label>
                  <input
                    type="number"
                    value={editPigCount}
                    onChange={(e) => setEditPigCount(e.target.value)}
                    placeholder="12"
                    min="0"
                    className="w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border border-white/50 text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all"
                  />
                </div>

                <button
                  onClick={handleUpdatePigCount}
                  className="input-modal-submit w-full bg-gradient-to-r from-blue-500 to-blue-600 text-white font-bold py-4 rounded-xl shadow-lg active:scale-95 transition-transform"
                >
                  Update
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Profile Modal */}
        {showProfileModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center responsive-modal-overlay bg-black/50 backdrop-blur-sm p-4">
            <div className="responsive-modal bg-white/30 backdrop-blur-xl border border-white/40 rounded-3xl shadow-2xl w-full max-w-sm md:max-w-md lg:max-w-lg">
              <div className="flex items-center justify-between p-5 border-b border-white/30">
                <h2 className="text-lg font-bold text-gray-900">Profile</h2>
                <button
                  onClick={() => setShowProfileModal(false)}
                  className="w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
                >
                  <X className="w-4 h-4 text-gray-700" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 bg-pink-100/80 rounded-full flex items-center justify-center">
                    <User className="w-6 h-6 text-pink-500" />
                  </div>
                  <div>
                    <div className="font-semibold text-gray-900">{user?.name || 'User'}</div>
                    <div className="text-sm text-gray-600">{user?.email || 'No email'}</div>
                  </div>
                </div>

                <div className="border-t border-white/30 pt-4">
                  <button onClick={() => navigate('/settings')} className="w-full bg-white/40 rounded-xl py-3 mb-3 font-semibold text-pink-700">Profile, farm settings & backup</button>
                  <button
                    onClick={handleLogout}
                    className="w-full flex items-center justify-center gap-2 bg-red-500 text-white font-bold py-3 rounded-xl shadow-lg active:scale-95 transition-transform"
                  >
                    <LogOut className="w-5 h-5" />
                    Logout
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Notifications Panel */}
        {showNotifications && (
          <div className="fixed inset-0 z-50 flex items-center justify-center responsive-modal-overlay bg-black/50 backdrop-blur-sm p-4">
            <div className="responsive-modal bg-white/30 backdrop-blur-xl border border-white/40 rounded-3xl shadow-2xl w-[90%] md:w-[70%] lg:w-[50%] max-h-[70%] overflow-y-auto">
              <div className="flex items-center justify-between p-4 border-b border-white/30">
                <h2 className="text-lg font-bold text-gray-900">Notifications</h2>
                <button
                  type="button"
                  onClick={() => setShowNotifications(false)}
                  aria-label="Close notifications"
                  className="w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
                >
                  <X className="w-4 h-4 text-gray-700" />
                </button>
              </div>

              <div className="p-4 space-y-3">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={markAllAsRead}
                    disabled={isMarkingAllRead}
                    className="min-h-11 w-full rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-bold text-blue-900 shadow-sm transition hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-700 disabled:cursor-wait disabled:opacity-70 sm:w-auto"
                  >
                    {isMarkingAllRead ? 'Marking as read…' : 'Mark all as read'}
                  </button>
                </div>
                {notificationActionFeedback && (
                  <p
                    role={notificationActionFeedback.type === 'error' ? 'alert' : 'status'}
                    className={`rounded-lg px-3 py-2 text-sm font-semibold ${notificationActionFeedback.type === 'error' ? 'bg-red-50 text-red-800' : 'bg-green-50 text-green-800'}`}
                  >
                    {notificationActionFeedback.message}
                  </p>
                )}
                {notifications.length === 0 ? (
                  <p className="text-gray-500 text-center py-4">No notifications</p>
                ) : (
                  notifications.map((notif) => {
                    const style = getNotificationStyle(notif.type);
                    const NotificationIcon = style.icon;
                    return (
                      <div
                        key={notif.id}
                        className={`bg-white/20 backdrop-blur-lg rounded-2xl p-4 shadow-lg border border-white/30 ${
                          !notif.is_read ? 'border-l-4 border-l-blue-500' : ''
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <div
                            className={`w-10 h-10 ${style.bg} rounded-full flex items-center justify-center flex-shrink-0`}
                          >
                            <NotificationIcon className={`h-5 w-5 ${style.color}`} strokeWidth={1.8} aria-hidden="true" />
                          </div>
                          <div className="flex-1">
                            <h3 className="font-bold text-sm text-gray-900">{notif.title}</h3>
                            <p className="text-xs text-gray-700">{notif.message}</p>
                            <p className="text-xs text-gray-500 mt-1">
                              {new Date(notif.created_at).toLocaleString()}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        <BottomNav active="Home" className="dashboard-bottom-nav" />
      </div>
    </div>
  );
}
