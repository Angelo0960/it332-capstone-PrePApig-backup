import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Cloud,
  CloudOff,
  TrendingUp,
  Home,
  Package,
  X,
  AlertTriangle,
  Calendar,
  Check,
  Plus,
  Search,
  ChevronDown,
} from 'lucide-react';
import backgroundImage from '../../src/assets/Gemini_Generated_Image_o4e5bbo4e5bbo4e5.webp';
import BottomNav from '../components/BottomNav';
import { API_BASE, getAuthHeaders } from '../api.js';
import { buildVaccinationDonePayload } from '../utils/markDonePayloads.js';
import { notifyFinancialDataChanged } from '../utils/financialRefresh.js';
import { getUserCacheKey, readCache, writeCache } from '../utils/cache.js';
import { buildBatchDisplayNames } from '../utils/batchNames.js';
import { shouldDisplayRecordNote } from '../utils/recordNotes.js';
import { formatLocalDate } from '../utils/dates.js';
import useOfflineStatus from '../hooks/useOfflineStatus.js';
import { getAgeOnDate, getVaccinationScheduleForAge, getCompletedVaccinationScheduleKeys, getScheduledVaccineNames } from '../utils/vaccinationSchedule.js';

// Helpers
const isVaccinationDue = (day, vaccine) => {
  return day >= vaccine.minDay && day <= vaccine.maxDay;
};
const isVaccinationOverdue = (day, vaccine) => {
  return day > vaccine.maxDay;
};

const getNextScheduledDate = (batch, vaccinationDate) => {
  const acquiredDate = batch?.dateAcquired || batch?.date_acquired || batch?.createdAt || batch?.created_at;
  if (!acquiredDate) return null;
  const ageDays = getAgeOnDate(batch, vaccinationDate);
  if (!Number.isFinite(ageDays)) return null;
  const next = getVaccinationScheduleForAge(ageDays).find((item) => item.day > ageDays);
  if (!next) return null;
  const due = new Date(`${String(acquiredDate).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(due.getTime())) return null;
  due.setDate(due.getDate() + next.day - (Number(batch.ageOnAcquisition ?? batch.age_on_acquisition) || 0));
  return formatLocalDate(due);
};


const InlineFieldError = ({ id, message }) => (
  message ? <p id={id} className="mt-1 text-xs font-semibold text-red-700" role="alert">{message}</p> : null
);
const SCHEDULED_VACCINE_NAMES = getScheduledVaccineNames();
const SCHEDULED_VACCINE_NAME_SET = new Set(SCHEDULED_VACCINE_NAMES.map((name) => name.trim().toLowerCase()));

export default function VaccinationScreen() {
  const navigate = useNavigate();

  const { isOnline, pendingSync } = useOfflineStatus();
  const [showRecordVaccination, setShowRecordVaccination] = useState(false);
  const [showRestockVaccine, setShowRestockVaccine] = useState(false);
  const [selectedBatch, setSelectedBatch] = useState('all');
  const [showBatchMenu, setShowBatchMenu] = useState(false);
  const [batchSearchTerm, setBatchSearchTerm] = useState('');
  const [debouncedBatchSearchTerm, setDebouncedBatchSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState(null);

  // Data
  const [vaccinationRecords, setVaccinationRecords] = useState([]);
  const [batches, setBatches] = useState([]);
  const [vaccineStock, setVaccineStock] = useState([]);
  const [pendingDone, setPendingDone] = useState({});

  // Form states
  const [vaccinationForm, setVaccinationForm] = useState({
    batch: '',
    vaccineType: '',
    doses: '',
    date: formatLocalDate(),
    notes: '',
  });
  const [restockForm, setRestockForm] = useState({
    vaccineType: '',
    doses: '',
    totalCost: '',
    expiryDate: '',
    purchaseDate: formatLocalDate(),
  });
  const restockIdempotencyKey = useRef(null);
  const [vaccinationErrors, setVaccinationErrors] = useState({});
  const [restockErrors, setRestockErrors] = useState({});
  const [vaccinationSaveError, setVaccinationSaveError] = useState('');
  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setDebouncedBatchSearchTerm(batchSearchTerm.trim().toLocaleLowerCase());
    }, 300);
    return () => window.clearTimeout(timeoutId);
  }, [batchSearchTerm]);

  const scheduledVaccineStock = vaccineStock.filter((item) =>
    SCHEDULED_VACCINE_NAME_SET.has(String(item.vaccine_name || '').trim().toLowerCase())
  );

  // Fetch batches
  const fetchBatches = async () => {
    const cacheKey = `batches:${getUserCacheKey()}`;
    const cached = readCache(cacheKey);
    if (Array.isArray(cached) && cached.length > 0) {
      setBatches(cached);
    }
    try {
      const res = await fetch(`${API_BASE}/pigs/all?all=true&available=true`, { headers: getAuthHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.success && json.data.length > 0) {
        const displayNames = buildBatchDisplayNames(json.data);
        const mapped = json.data.filter((batch) => !batch.status || String(batch.status).toLowerCase() === 'active').map((batch) => {
          const day = getAgeOnDate(batch, formatLocalDate()) ?? 0;
          return {
            id: batch.id,
            batch_code: batch.batch_code,
            name: displayNames.get(String(batch.id)) || 'Batch',
            day: day,
            pigCount: batch.pig_count || 0,
            breed: batch.breed,
            startWeight: batch.start_weight,
            currentWeight: batch.current_weight,
            dateAcquired: batch.date_acquired,
            createdAt: batch.created_at,
            ageOnAcquisition: batch.age_on_acquisition,
            status: batch.status,
          };
        });
        setBatches(mapped);
        writeCache(cacheKey, mapped);

      } else {
        throw new Error('No batches found');
      }
    } catch (err) {
      console.warn('Could not fetch batches:', err.message);

      setBatches([]);
    }
  };

  // Fetch vaccinations
  const fetchVaccinations = async () => {
    setLoading(true);
    setError(null);
    const cacheKey = `vaccination-records:${getUserCacheKey()}:${selectedBatch}`;
    const cached = readCache(cacheKey);
    if (Array.isArray(cached)) {
      setVaccinationRecords(cached);
      setLoading(false);
    }
    try {
      let url = `${API_BASE}/vaccinations/all?all=true`;
      if (selectedBatch !== 'all') {
        url = `${API_BASE}/vaccinations/batch/${selectedBatch}`;
      }
      const res = await fetch(url, { headers: getAuthHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.success) {
        const records = json.data || [];
        setVaccinationRecords(records);
        writeCache(cacheKey, records);

      } else {
        throw new Error(json.message || 'No records');
      }
    } catch (err) {
      console.warn('Could not fetch vaccination records:', err.message);

      setVaccinationRecords([]);
      setError('Unable to load vaccination records. Please retry.');
    } finally {
      setLoading(false);
    }
  };

  // Fetch vaccine stock
  const fetchVaccineStock = async () => {
    const cacheKey = `vaccine-stock:${getUserCacheKey()}`;
    const cached = readCache(cacheKey);
    if (Array.isArray(cached)) setVaccineStock(cached);
    try {
      const res = await fetch(`${API_BASE}/vaccinations/stock`, { headers: getAuthHeaders() });
      if (!res.ok) throw new Error('Failed to fetch stock');
      const json = await res.json();
      if (json.success) {
        const stocks = json.data || [];
        setVaccineStock(stocks);
        writeCache(cacheKey, stocks);
      }
    } catch (err) {
      console.warn('Could not fetch vaccine stock:', err.message);
      setVaccineStock([]);
    }
  };

  const fetchVaccinationOverview = async () => {
    setIsRefreshing(true);
    setLoading(true);
    const userKey = getUserCacheKey();
    const cachedBatches = readCache(`batches:${userKey}`);
    const cachedRecords = readCache(`vaccination-records:${userKey}:all`);
    const cachedStock = readCache(`vaccine-stock:${userKey}`);
    if (Array.isArray(cachedBatches)) setBatches(cachedBatches);
    if (Array.isArray(cachedRecords)) setVaccinationRecords(cachedRecords);
    if (Array.isArray(cachedStock)) setVaccineStock(cachedStock);
    const hasCachedOverview = Array.isArray(cachedBatches) || Array.isArray(cachedRecords) || Array.isArray(cachedStock);
    if (hasCachedOverview) setLoading(false);

    try {
      const res = await fetch(`${API_BASE}/vaccinations/overview`, { headers: getAuthHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.message || 'Failed to load vaccination overview');
      const overview = json.data || {};
      const displayNames = buildBatchDisplayNames(overview.batches || []);
      const mappedBatches = (overview.batches || []).filter((batch) => !batch.status || String(batch.status).toLowerCase() === 'active').map((batch) => {
        const day = getAgeOnDate(batch, formatLocalDate()) ?? 0;
        return {
          id: batch.id,
          batch_code: batch.batch_code,
          name: displayNames.get(String(batch.id)) || 'Batch',
          day,
          pigCount: batch.pig_count || 0,
          breed: batch.breed,
          startWeight: batch.start_weight,
          currentWeight: batch.current_weight,
          dateAcquired: batch.date_acquired,
          createdAt: batch.created_at,
          ageOnAcquisition: batch.age_on_acquisition,
          status: batch.status,
        };
      });
      setBatches(mappedBatches);
      setVaccinationRecords(overview.records || []);
      setVaccineStock(overview.stock || []);
      writeCache(`batches:${userKey}`, mappedBatches);
      writeCache(`vaccination-records:${userKey}:all`, overview.records || []);
      writeCache(`vaccine-stock:${userKey}`, overview.stock || []);
      setLoading(false);
      setIsRefreshing(false);
    } catch (err) {
      console.warn('Could not fetch vaccination overview:', err.message);
      setIsRefreshing(false);
      void Promise.all([fetchBatches(), fetchVaccineStock(), fetchVaccinations()]);
    }
  };

  // Load data
  useEffect(() => {
    fetchVaccinationOverview();
  }, []);

  useEffect(() => {
    const refreshAfterSync = () => { void fetchVaccinationOverview(); };
    window.addEventListener('prepapig:offline-sync-complete', refreshAfterSync);
    return () => window.removeEventListener('prepapig:offline-sync-complete', refreshAfterSync);
  }, []);

  useEffect(() => {
    if (selectedBatch !== 'all') fetchVaccinations();
  }, [selectedBatch]);

  // Save vaccination (used by both modal and direct marking)
  const handleSaveVaccination = async (formData) => {
    setVaccinationSaveError('');
    try {
      const res = await fetch(`${API_BASE}/vaccinations/create`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(formData),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.message || `Unable to save vaccination (HTTP ${res.status}).`);
      }
      if (json.success) {
        const savedRecord = Array.isArray(json.data) ? json.data[0] : json.data;
        if (savedRecord && (selectedBatch === 'all' || String(savedRecord.batch_id) === String(selectedBatch))) {
          setVaccinationRecords((records) => {
            const updatedRecords = [savedRecord, ...records];
            writeCache(`vaccination-records:${getUserCacheKey()}:${selectedBatch}`, updatedRecords);
            return updatedRecords;
          });
        }
        setShowRecordVaccination(false);
        setVaccinationForm({
          batch: '',
          vaccineType: '',
          doses: '',
          date: formatLocalDate(),
          notes: '',
        });
        void fetchVaccineStock();
        notifyFinancialDataChanged();
        return true;
      } else {
        throw new Error(json.message || 'Unable to save vaccination. Please try again.');
      }
    } catch (err) {
      setVaccinationSaveError(err.message || 'Unable to save vaccination. Please try again.');
      return false;
    }
  };

  // Direct "Mark as Done" – no modal
  const handleDirectMarkAsDone = async (batchId, vaccineName, doses, notes) => {
    const batch = batches.find((item) => String(item.id) === String(batchId));
    const doseCount = Number(doses);
    if (!batch || Number(batch.pigCount) <= 0 || !Number.isSafeInteger(doseCount) || doseCount <= 0) return;
    setPendingDone((current) => ({ ...current, [batchId]: true }));
    const vaccinationDate = formatLocalDate();
    const payload = buildVaccinationDonePayload({
      batchId,
      vaccineName,
      doses,
      nextDueDate: getNextScheduledDate(batch, vaccinationDate),
      notes,
    });
    const saved = await handleSaveVaccination(payload);
    if (!saved) {
      setPendingDone((current) => {
        const next = { ...current };
        delete next[batchId];
        return next;
      });
    } else {
      setPendingDone((current) => {
        const next = { ...current };
        delete next[batchId];
        return next;
      });
    }
  };

  // Modal submit
  const handleFormSubmit = () => {
    const errors = {};
    const dosage = Number(vaccinationForm.doses);
    const selectedFormBatch = batches.find((batch) => String(batch.id) === String(vaccinationForm.batch));
    if (!vaccinationForm.batch) errors.batch = 'Batch is required';
    else if (Number(selectedFormBatch?.pigCount ?? 0) <= 0) errors.batch = 'Add at least one pig to this batch before recording vaccination';
    if (!vaccinationForm.vaccineType) errors.vaccineType = 'Vaccine type is required';
    if (!String(vaccinationForm.doses).trim()) errors.doses = 'Doses are required';
    else if (!Number.isSafeInteger(dosage) || dosage < 1 || dosage > 10000) errors.doses = 'Enter a whole number of doses from 1 to 10,000';
    if (!vaccinationForm.date) errors.date = 'Date is required';
    setVaccinationErrors(errors);
    if (Object.keys(errors).length > 0) return;

    const payload = {
      batch_id: vaccinationForm.batch,
      vaccine_name: vaccinationForm.vaccineType,
      vaccination_date: vaccinationForm.date,
      dosage,
      notes: vaccinationForm.notes,
      next_due_date: getNextScheduledDate(
        batches.find((batch) => String(batch.id) === String(vaccinationForm.batch)),
        vaccinationForm.date
      ),
      administered_by: 'Farmer',
      status: 'Completed',
    };
    handleSaveVaccination(payload);
  };

  // Restock vaccine
  const handleRestock = async () => {
    const errors = {};
    const vaccineName = String(restockForm.vaccineType || '').trim();
    const quantity = Number(restockForm.doses);
    const totalPurchaseCost = Number(restockForm.totalCost);
    const expiryDate = String(restockForm.expiryDate || '').trim();
    const purchaseDate = String(restockForm.purchaseDate || '').trim();
    const today = formatLocalDate();

    if (!vaccineName) errors.vaccineType = 'Vaccine type is required';
    if (!String(restockForm.doses).trim()) errors.doses = 'Doses added are required';
    else if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 10000) errors.doses = 'Enter a whole number of doses from 1 to 10,000';
    if (!String(restockForm.totalCost).trim()) errors.totalCost = 'Total purchase cost is required';
    else if (!Number.isFinite(totalPurchaseCost) || totalPurchaseCost < 0) errors.totalCost = 'Enter a valid non-negative total purchase cost';
    else if (Math.abs(totalPurchaseCost * 100 - Math.round(totalPurchaseCost * 100)) > 1e-7) errors.totalCost = 'Use no more than two decimal places';
    if (!purchaseDate) errors.purchaseDate = 'Purchase date is required';
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate) || !Number.isFinite(Date.parse(`${purchaseDate}T00:00:00Z`)) || new Date(`${purchaseDate}T00:00:00Z`).toISOString().slice(0, 10) !== purchaseDate) errors.purchaseDate = 'Enter a valid purchase date';
    else if (purchaseDate > today) errors.purchaseDate = 'Purchase date cannot be in the future';
    if (!expiryDate) errors.expiryDate = 'Expiry date is required';
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate) || !Number.isFinite(Date.parse(`${expiryDate}T00:00:00Z`)) || new Date(`${expiryDate}T00:00:00Z`).toISOString().slice(0, 10) !== expiryDate) errors.expiryDate = 'Enter a valid expiry date';
    else if (expiryDate < today || expiryDate < purchaseDate) errors.expiryDate = 'Expiry date cannot be before today or the purchase date';

    setRestockErrors(errors);
    if (Object.keys(errors).length > 0) return;

    try {
      const idempotencyKey = restockIdempotencyKey.current || globalThis.crypto?.randomUUID?.();
      if (!idempotencyKey) throw new Error('Secure purchase request IDs are unavailable in this browser.');
      restockIdempotencyKey.current = idempotencyKey;
      const res = await fetch(`${API_BASE}/vaccinations/stock/update`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          vaccine_name: vaccineName,
          stock_quantity: quantity,
          expiry_date: expiryDate,
          purchase_date: purchaseDate,
          purchase_total_cost: totalPurchaseCost,
          idempotency_key: idempotencyKey,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.message || `Failed to restock (HTTP ${res.status})`);
      }

      restockIdempotencyKey.current = null;
      setRestockErrors({});
      alert(json.needsReview
        ? 'The save outcome is unclear. Check vaccine stock on the server before retrying.'
        : json.duplicate
          ? 'This vaccine restock was already recorded; inventory was not added twice.'
          : json.queued
            ? 'Vaccine restock saved on this device; waiting to sync.'
            : 'Vaccine restock recorded successfully.');
      setShowRestockVaccine(false);
      setRestockForm({ vaccineType: '', doses: '', totalCost: '', expiryDate: '', purchaseDate: formatLocalDate() });
      void fetchVaccineStock();
      notifyFinancialDataChanged();
    } catch (err) {
      setRestockErrors((current) => ({ ...current, form: err.message || 'Unable to save vaccine stock. Please try again.' }));
    }
  };

  // Computed – safe parsing
  const getBatchName = (batchId) => {
    const batch = batches.find((b) => b.id === batchId);
    return batch ? batch.name : 'Unknown';
  };

  const getBatchPigCount = (batchId) => {
    const batch = batches.find((b) => b.id === batchId);
    return batch?.pigCount ?? 0;
  };

  const getVaccinePrice = (name) => {
    if (!name) return null;
    const trimmed = name.trim();
    const stock = vaccineStock.find((s) => s.vaccine_name?.trim() === trimmed);
    if (stock?.price_per_dose == null || stock.price_per_dose === '') return null;
    const price = Number(stock.price_per_dose);
    return Number.isFinite(price) && price >= 0 ? price : null;
  };

  const calculateBatchVaccinationExpense = (batchId) => {
    const filtered = batchId === 'all'
      ? vaccinationRecords
      : vaccinationRecords.filter((r) => String(r.batch_id) === String(batchId));
    let total = 0;
    for (const rec of filtered) {
      if (rec.dosage === null || rec.dosage === undefined || rec.dosage === ''
        || rec.price_per_dose_at_usage === null || rec.price_per_dose_at_usage === undefined || rec.price_per_dose_at_usage === '') return null;
      const dosage = Number(rec.dosage);
      const priceAtUsage = Number(rec.price_per_dose_at_usage);
      if (!Number.isSafeInteger(dosage) || dosage <= 0 || !Number.isFinite(priceAtUsage) || priceAtUsage < 0) return null;
      total += dosage * priceAtUsage;
    }
    return total;
  };

  const countMissingVaccineCostSnapshots = (records) => records.filter((record) => {
    if (record.dosage === null || record.dosage === undefined || record.dosage === ''
      || record.price_per_dose_at_usage === null || record.price_per_dose_at_usage === undefined || record.price_per_dose_at_usage === '') return true;
    const dosage = Number(record.dosage);
    const price = Number(record.price_per_dose_at_usage);
    return !Number.isSafeInteger(dosage) || dosage <= 0 || !Number.isFinite(price) || price < 0;
  }).length;

  const selectedBatchData = batches.find((b) => String(b.id) === String(selectedBatch));
  const filteredBatchOptions = useMemo(() => {
    if (!debouncedBatchSearchTerm) return batches;
    return batches.filter((batch) => [batch.name, batch.batch_code, batch.pigCount, batch.dateAcquired]
      .join(' ')
      .toLocaleLowerCase()
      .includes(debouncedBatchSearchTerm));
  }, [batches, debouncedBatchSearchTerm]);
  const showAllBatchesOption = !debouncedBatchSearchTerm || 'all batches'.includes(debouncedBatchSearchTerm);
  const batchSelectorValue = selectedBatch === 'all' ? 'All Batches' : selectedBatchData?.name || 'Select a batch';
  const batchOptionDetails = (batch) => `${batch.pigCount ?? 0} pigs${batch.dateAcquired ? ` · Acquired ${String(batch.dateAcquired).slice(0, 10)}` : ''}`;
  const batchExpense = useMemo(
    () => calculateBatchVaccinationExpense(selectedBatch),
    [selectedBatch, vaccinationRecords, vaccineStock]
  );
  const missingVaccineCostCount = useMemo(() => countMissingVaccineCostSnapshots(
    selectedBatch === 'all' ? vaccinationRecords : vaccinationRecords.filter((record) => String(record.batch_id) === String(selectedBatch))
  ), [selectedBatch, vaccinationRecords]);
  const filteredRecords = vaccinationRecords;
  const scheduleBatches = batches;

  const totalDoses = useMemo(
    () => vaccinationRecords.reduce((sum, r) => sum + (Number(r.dosage) || 0), 0),
    [vaccinationRecords]
  );
  const restockQuantity = Number(restockForm.doses);
  const restockTotal = Number(restockForm.totalCost);
  const restockPricePerDose = String(restockForm.totalCost).trim()
    && Number.isSafeInteger(restockQuantity) && restockQuantity > 0
    && Number.isFinite(restockTotal) && restockTotal >= 0
    ? Math.round((restockTotal / restockQuantity + Number.EPSILON) * 1_000_000) / 1_000_000
    : null;

  return (
    <div className="dashboard-theme mobile-screen-shell min-h-screen w-full relative overflow-hidden flex flex-col">
      <div className="absolute inset-0">
        <img src={backgroundImage} alt="Farm Background" className="w-full h-full object-cover saturate-[0.65] brightness-[0.9] blur-[2px]" />
      </div>
      <div className="absolute inset-0 bg-gradient-to-br from-[#F4F7F5]/80 via-[#EDF3EF]/72 to-[#DCE9E1]/76" />

      <div className="mobile-screen-layer relative z-10 flex flex-col flex-1 min-h-screen">
        {/* Header */}
        <div className="px-4 md:px-8 lg:px-12 pt-3 pb-2 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={() => navigate('/dashboard')}
              className="md:hidden w-9 h-9 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
            >
              <ArrowLeft className="w-5 h-5 text-gray-700" />
            </button>
            <div>
              <h1 className="text-xl font-bold text-gray-900 lg:text-2xl">Vaccination Manager</h1>
              <p className="hidden text-sm text-gray-600 lg:block">Monitor and manage vaccines across all batches</p>
            </div>
          </div>
          <div className="vaccination-header-actions flex items-center gap-2">
            <button onClick={() => setShowRecordVaccination(true)} className="hidden lg:inline-flex items-center gap-2 rounded-2xl bg-[#ff2f72] px-4 py-2.5 text-xs font-bold text-white shadow-lg shadow-[#ff2f72]/25">
              <Plus className="w-4 h-4" /> Record Vaccination
            </button>
            <button onClick={() => { setRestockErrors({}); setShowRestockVaccine(true); }} className="hidden lg:inline-flex items-center gap-2 rounded-2xl bg-white/65 px-4 py-2.5 text-xs font-bold text-emerald-700 border border-white/70 shadow-lg">
              <Plus className="w-4 h-4" /> Purchase Vaccine
            </button>
            <button className="relative w-9 h-9 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_6px_rgba(255,255,255,0.7)] transition-all">
              {isOnline ? (
                <>
                  <Cloud className="w-5 h-5 text-green-600" />
                  <Check className="w-3 h-3 text-green-600 absolute top-0 right-0" />
                </>
              ) : (
                <CloudOff className="w-5 h-5 text-gray-500" />
              )}
              {pendingSync > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 rounded-full text-white text-[10px] font-bold flex items-center justify-center">
                  {pendingSync}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Batch Selector */}
        <div className="px-4 md:px-8 lg:px-12 mb-4">
          <div
            className="vaccination-batch-selector relative z-50 isolate rounded-2xl border border-white/30 bg-white/20 p-3 shadow-lg backdrop-blur-lg"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setShowBatchMenu(false);
            }}
          >
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" aria-hidden="true" />
              <input
                type="search"
                role="combobox"
                aria-label="Search or select a batch"
                aria-autocomplete="list"
                aria-expanded={showBatchMenu}
                aria-controls="vaccination-batch-options"
                value={showBatchMenu ? batchSearchTerm : batchSelectorValue}
                onFocus={() => {
                  if (!showBatchMenu) setBatchSearchTerm('');
                  setShowBatchMenu(true);
                }}
                onChange={(event) => {
                  setBatchSearchTerm(event.target.value);
                  setShowBatchMenu(true);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setShowBatchMenu(false);
                  if (event.key === 'ArrowDown') setShowBatchMenu(true);
                }}
                placeholder="Search batches..."
                className="min-h-11 w-full rounded-xl border border-gray-300 bg-white py-2 pl-10 pr-11 text-base font-semibold text-gray-900 outline-none transition focus:border-pink-500 focus:ring-2 focus:ring-pink-200"
              />
              <button
                type="button"
                aria-label={showBatchMenu ? 'Close batch options' : 'Open batch options'}
                onClick={() => {
                  if (!showBatchMenu) setBatchSearchTerm('');
                  setShowBatchMenu((open) => !open);
                }}
                className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-gray-600 hover:bg-white/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-pink-500"
              >
                <ChevronDown size={18} className={showBatchMenu ? 'rotate-180 transition-transform' : 'transition-transform'} aria-hidden="true" />
              </button>
            </div>
            {showBatchMenu && (
              <div
                id="vaccination-batch-options"
                role="listbox"
                aria-label="Batch options"
                className="absolute left-3 right-3 top-full z-50 mt-2 max-h-72 overflow-y-auto rounded-xl border border-gray-300 bg-white p-1 shadow-2xl ring-1 ring-black/10"
              >
                {showAllBatchesOption && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={selectedBatch === 'all'}
                    onClick={() => {
                      setSelectedBatch('all');
                      setBatchSearchTerm('');
                      setShowBatchMenu(false);
                    }}
                    className={`flex min-h-11 w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-semibold transition ${selectedBatch === 'all' ? 'bg-pink-100 text-pink-900' : 'text-gray-900 hover:bg-gray-100'}`}
                  >
                    <span>All Batches</span>
                    {selectedBatch === 'all' && <Check size={16} aria-hidden="true" />}
                  </button>
                )}
                {filteredBatchOptions.map((batch) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={String(selectedBatch) === String(batch.id)}
                    key={batch.id}
                    onClick={() => {
                      setSelectedBatch(String(batch.id));
                      setBatchSearchTerm('');
                      setShowBatchMenu(false);
                    }}
                    className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition ${String(selectedBatch) === String(batch.id) ? 'bg-pink-100 text-pink-900' : 'text-gray-900 hover:bg-gray-100'}`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold">{batch.name}</span>
                      <span className="block truncate text-xs text-gray-600">{batchOptionDetails(batch)}</span>
                    </span>
                    {String(selectedBatch) === String(batch.id) && <Check size={16} className="shrink-0" aria-hidden="true" />}
                  </button>
                ))}
                {!showAllBatchesOption && filteredBatchOptions.length === 0 && (
                  <p className="px-3 py-3 text-sm text-gray-600">No matching batches.</p>
                )}
              </div>
            )}
            <p className="mt-2 text-xs text-gray-600">Search and select a batch to filter vaccination records and summaries.</p>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="vaccination-desktop-content flex-1 min-h-0 overflow-y-auto mobile-page-content px-4 md:px-8 lg:px-12 pb-24">
          {loading ? (
            <div className="flex items-center justify-center h-40">
              <div className="text-gray-600">Loading...</div>
            </div>
          ) : error ? (
            <div className="bg-red-100/20 border border-red-300/50 rounded-xl p-4 text-red-700">
              <p>Error: {error}</p>
              <button onClick={fetchVaccinations} className="mt-2 underline">
                Retry
              </button>
            </div>
          ) : (
            <>
              {/* Summary Cards */}
              <div className="vaccination-summary-cards grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 mb-4">
                <div className="vaccination-summary-card bg-white/20 backdrop-blur-lg rounded-2xl p-4 border border-white/30 shadow-lg">
                  <div className="vaccination-summary-label mb-2 text-xs text-gray-700 font-semibold uppercase tracking-wide">
                    Total Vaccines Administered
                  </div>
                  <div className="vaccination-summary-value mb-1 font-extrabold text-gray-900">
                    {isNaN(totalDoses) ? 0 : totalDoses}
                  </div>
                  <div className="vaccination-summary-caption mt-2 text-xs text-gray-600 font-semibold">doses</div>
                </div>

                <div className="vaccination-summary-card bg-white/20 backdrop-blur-lg rounded-2xl p-4 border border-white/30 shadow-lg">
                  <div className="vaccination-summary-label mb-2 text-xs text-gray-700 font-semibold uppercase tracking-wide">
                    {selectedBatch === 'all' ? 'Total Vaccination Expenses' : selectedBatchData?.name || 'Unknown'}
                  </div>
                  <div className="vaccination-summary-value mb-1 font-extrabold text-gray-900">
                    {batchExpense == null ? 'Unavailable' : `₱${batchExpense.toLocaleString('en-PH', { maximumFractionDigits: 0 })}`}
                  </div>
                  <div className="vaccination-summary-caption mt-2 text-xs text-gray-600">
                    {missingVaccineCostCount > 0
                      ? `Unavailable: ${missingVaccineCostCount} record(s) lack a valid dose or transaction-time price`
                      : selectedBatch === 'all' ? 'Across all batches' : 'Vaccination expenses for this batch'}
                  </div>
                </div>
              </div>

              {/* Vaccine Stock Table */}
              <div className="vaccination-stock-card bg-white/20 backdrop-blur-lg rounded-2xl border border-white/30 overflow-hidden shadow-lg mb-4">
                <div className="p-4 border-b border-white/20">
                  <h3 className="font-semibold text-gray-900">Scheduled Vaccine Stock</h3>
                </div>
                <div className="divide-y divide-white/20">
                  {scheduledVaccineStock.length === 0 ? (
                    <div className="p-4 text-center text-gray-500 text-sm">
                      No stock recorded for the scheduled vaccines or medications.
                    </div>
                  ) : (
                    scheduledVaccineStock.map((item) => {
                      const isLow = item.stock_quantity < 10;
                      const isExpiringSoon =
                        item.expiry_date &&
                        new Date(item.expiry_date) < new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
                      let statusBadge = 'OK';
                      let statusColor = 'bg-green-100/80 border-green-300/50 text-green-700';
                      const isExpired = item.expiry_date && new Date(item.expiry_date) < new Date();
                      if (isExpired) {
                        statusBadge = 'Expired';
                        statusColor = 'bg-red-100/80 border-red-300/50 text-red-700';
                      } else if (isLow) {
                        statusBadge = 'Low Stock';
                        statusColor = 'bg-red-100/80 border-red-300/50 text-red-700';
                      } else if (isExpiringSoon) {
                        statusBadge = 'Expiring Soon';
                        statusColor = 'bg-orange-100/80 border-orange-300/50 text-orange-700';
                      }
                      return (
                        <div key={item.id} className="p-4">
                          <div className="flex items-center justify-between mb-2">
                            <div className="font-medium text-gray-900">{item.vaccine_name}</div>
                            <span
                              className={`px-3 py-1 ${statusColor} rounded-full text-xs font-semibold`}
                            >
                              {statusBadge}
                            </span>
                          </div>
                          <div className="text-xs text-gray-600">
                            {item.stock_quantity} doses · Exp:{' '}
                            {item.expiry_date
                              ? new Date(item.expiry_date).toLocaleDateString('en-US', {
                                  month: 'short',
                                  day: 'numeric',
                                  year: 'numeric',
                                })
                              : 'N/A'}
                            {item.price_per_dose == null ? ' · Cost unavailable' : ` · ₱${Number(item.price_per_dose).toFixed(2)}/dose`}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="vaccination-action-buttons grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 mb-4">
                <button
                  onClick={() => setShowRecordVaccination(true)}
                  className="bg-gradient-to-r from-emerald-500 to-teal-600 text-white font-bold py-3 rounded-xl shadow-[6px_6px_12px_rgba(16,185,129,0.3),-6px_-6px_12px_rgba(255,255,255,0.5)] active:shadow-[inset_3px_3px_6px_rgba(5,150,105,0.4),inset_-3px_-3px_6px_rgba(110,231,183,0.4)] transition-all"
                >
                  Record Vaccination
                </button>
                <button
                  onClick={() => { setRestockErrors({}); setShowRestockVaccine(true); }}
                  className="bg-white/30 backdrop-blur-lg border border-white/40 text-emerald-700 font-bold py-3 rounded-xl shadow-[6px_6px_12px_rgba(0,0,0,0.1),-6px_-6px_12px_rgba(255,255,255,0.8)] active:shadow-[inset_3px_3px_6px_rgba(0,0,0,0.1),inset_-3px_-3px_6px_rgba(255,255,255,0.8)] transition-all"
                >
                  Purchase Vaccine
                </button>
              </div>

              {/* Automated Vaccination Schedule */}
              <div className="vaccination-schedule-card bg-white/20 backdrop-blur-lg rounded-2xl border border-white/30 p-4 shadow-lg mb-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="font-semibold text-gray-900">
                    Automated Vaccination Schedule
                    {selectedBatch !== 'all' && ` - ${selectedBatchData?.name || ''}`}
                  </h3>
                  <div className="px-2 py-1 bg-blue-100/80 border border-blue-300/50 rounded-full text-xs text-blue-700 font-semibold flex items-center gap-1">
                    <div className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-pulse"></div>
                    Auto
                  </div>
                </div>

                <div className="space-y-3">
                  {scheduleBatches
                    .filter((batch) => (selectedBatch === 'all' ? true : String(batch.id) === String(selectedBatch)))
                    .map((batch) => {
                      const day = batch.day || 0;
                      const pigCount = batch.pigCount || 0;

                      const scheduleForBatch = getVaccinationScheduleForAge(day);
                      const completedScheduleKeys = getCompletedVaccinationScheduleKeys({
                        batch,
                        records: vaccinationRecords,
                        occurrences: scheduleForBatch,
                        currentAge: day,
                        currentDate: formatLocalDate(),
                      });
                      const vaccineStatuses = scheduleForBatch.map((vax) => {
                        const isCompleted = completedScheduleKeys.has(vax.key);
                        const isDue = !isCompleted && isVaccinationDue(day, vax);
                        const isOverdue = !isCompleted && isVaccinationOverdue(day, vax);
                        const isUpcoming = !isCompleted && !isDue && !isOverdue;
                        return {
                          ...vax,
                          isCompleted,
                          isDue,
                          isOverdue,
                          isUpcoming,
                          status: isCompleted
                            ? 'Completed'
                            : isDue
                            ? 'Due Now'
                            : isOverdue
                            ? 'Overdue'
                            : 'Scheduled',
                        };
                      });

                      const completedCount = vaccineStatuses.filter((v) => v.isCompleted).length;
                      const nextVax = vaccineStatuses.find((v) => !v.isCompleted);
                      const dueThroughCurrentAge = vaccineStatuses.filter((v) => v.day <= day);
                      const isAllComplete = dueThroughCurrentAge.length > 0
                        && dueThroughCurrentAge.every((v) => v.isCompleted);
                      const hasOverdue = vaccineStatuses.some((v) => v.isOverdue);
                      const hasDue = vaccineStatuses.some((v) => v.isDue);
                      const isPending = Boolean(pendingDone[batch.id]);
                      const overallStatus = isPending
                        ? 'Saving...'
                        : isAllComplete
                        ? 'Up to date'
                        : hasOverdue
                        ? 'Overdue'
                        : hasDue
                        ? 'Due Now'
                        : 'Scheduled';

                      return (
                        <div
                          key={batch.id}
                          className={`bg-white/30 backdrop-blur-sm rounded-xl p-3 border border-white/30 ${
                            hasOverdue ? 'bg-red-50/40 border-red-200/50' : ''
                          }`}
                        >
                          <div className="flex items-start justify-between mb-2">
                            <div className="flex-1">
                              <div className="font-semibold text-gray-900 text-sm">
                                {batch.name} – {pigCount} pigs · Day {day}
                              </div>

                              {/* Progress bar */}
                              <div className="flex items-center gap-1 mt-2 mb-2">
                                {vaccineStatuses.map((vax) => (
                                  <div
                                    key={vax.key}
                                    className={`flex-1 h-1.5 rounded-full transition-all ${
                                      vax.isCompleted
                                        ? 'bg-green-500'
                                        : vax.isDue
                                        ? 'bg-yellow-500'
                                        : vax.isOverdue
                                        ? 'bg-red-500'
                                        : 'bg-gray-300'
                                    }`}
                                    title={`${vax.label} · Day ${vax.day} · ${vax.status}`}
                                  />
                                ))}
                              </div>

                              <div className="text-xs text-gray-600">
                                Completed: {completedCount}/{vaccineStatuses.length} scheduled doses
                              </div>

                              {nextVax && (
                                <>
                                  <div className="text-sm text-gray-700 mt-2">
                                    Next: {nextVax.label}
                                  </div>
                                  <div className="text-xs text-gray-600">
                                    Day {nextVax.day} · {nextVax.doseMlPerPig} mL per pig · {nextVax.doseMlPerPig * pigCount} mL total ({nextVax.dosesPerPig * pigCount} doses)
                                  </div>
                                  {nextVax.isOverdue && (
                                    <div className="text-xs text-red-600 font-semibold mt-1">
                                      ⚠️ Overdue by {day - nextVax.maxDay} day
                                      {day - nextVax.maxDay > 1 ? 's' : ''}
                                    </div>
                                  )}
                                  {nextVax.isDue && (
                                    <div className="text-xs text-yellow-700 font-semibold mt-1 flex items-center gap-1">
                                      <AlertTriangle className="w-3 h-3" />
                                      Due now
                                    </div>
                                  )}
                                  {nextVax.isUpcoming && (
                                    <div className="text-xs text-blue-600 font-medium mt-1">
                                      In {nextVax.minDay - day} day
                                      {nextVax.minDay - day !== 1 ? 's' : ''}
                                    </div>
                                  )}
                                </>
                              )}

                              {isAllComplete && (
                                <div className="text-xs text-green-600 font-semibold mt-2 flex items-center gap-1">
                                  <Check className="w-3 h-3" />
                                  All doses due through Day {day} are complete
                                </div>
                              )}
                            </div>

                            <span
                              className={`px-3 py-1 rounded-full text-xs font-semibold ${
                                overallStatus === 'Overdue'
                                  ? 'bg-red-100/80 border border-red-300/50 text-red-700'
                                  : overallStatus === 'Due Now'
                                  ? 'bg-yellow-100/80 border border-yellow-300/50 text-yellow-700'
                                  : overallStatus === 'Scheduled'
                                  ? 'bg-blue-100/80 border border-blue-300/50 text-blue-700'
                                  : 'bg-green-100/80 border border-green-300/50 text-green-700'
                              }`}
                            >
                              {overallStatus}
                            </span>
                          </div>

                          {/* Mark as Done button */}
                          {!isAllComplete && (hasDue || hasOverdue) &&
                            (() => {
                              const dueVax = vaccineStatuses.find((v) => v.isDue || v.isOverdue);
                              if (!dueVax) return null;
                              return (
                                <button
                                  disabled={isPending || pigCount <= 0}
                                  onClick={() => {
                                    const doses = String(dueVax.dosesPerPig * pigCount);
                                    const notes = `${dueVax.label}: ${dueVax.doseMlPerPig} mL per pig; ${dueVax.doseMlPerPig * pigCount} mL total for ${pigCount} pigs.`;
                                    handleDirectMarkAsDone(batch.id, dueVax.vaccine, doses, notes);
                                  }}
                                  className="w-full bg-gradient-to-r from-green-500 to-green-600 text-white text-sm font-semibold py-2 rounded-lg shadow-lg active:scale-95 transition-all"
                                >
                                  {isPending ? 'Saving...' : pigCount <= 0 ? 'No pigs in batch' : 'Mark as Done'}
                                </button>
                              );
                            })()}
                        </div>
                      );
                    })}
                </div>

              </div>

              {/* Vaccination History */}
              <div className="vaccination-history-card bg-white/20 backdrop-blur-lg rounded-2xl border border-white/30 overflow-hidden shadow-lg mb-4">
                <div className="p-4 border-b border-white/20">
                  <h3 className="font-semibold text-gray-900">
                    Vaccination History
                    {selectedBatch !== 'all' && ` - ${selectedBatchData?.name || ''}`}
                  </h3>
                </div>
                <div className="divide-y divide-white/20">
                  {filteredRecords.length === 0 ? (
                    <div className="p-8 text-center text-gray-500 text-sm">
                      No vaccination records found
                    </div>
                  ) : (
                    filteredRecords.slice(0, 10).map((record) => (
                      <div key={record.id} className="p-4">
                        <div className="flex items-start justify-between">
                          <div className="flex-1">
                            <div className="font-medium text-gray-900 text-sm">
                              {record.batch_name || getBatchName(record.batch_id)} · {getBatchPigCount(record.batch_id)} pigs
                            </div>
                            <div className="text-xs text-gray-700 mt-1">
                              {record.vaccine_name} · {record.dosage} doses
                            </div>
                            <div className="text-xs text-gray-500 mt-1">
                              {new Date(record.vaccination_date).toLocaleDateString('en-US', {
                                month: 'short',
                                day: 'numeric',
                                year: 'numeric',
                              })}
                            </div>
                            {shouldDisplayRecordNote(record.notes) && (
                              <div className="text-xs text-gray-600 mt-1 italic">
                                "{record.notes}"
                              </div>
                            )}
                          </div>
                          <span className="max-w-[45%] truncate whitespace-nowrap px-2 py-1 bg-blue-100/80 border border-blue-300/50 rounded-full text-xs text-blue-700 font-semibold" title={record.batch_name || getBatchName(record.batch_id)}>
                            {record.batch_name || getBatchName(record.batch_id)}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Record Vaccination Modal */}
        {showRecordVaccination && (
          <div className="fixed inset-0 z-50 flex items-center justify-center responsive-modal-overlay bg-black/50 backdrop-blur-sm p-4">
            <div className="input-modal vaccination-input-modal responsive-modal bg-white/30 backdrop-blur-xl border border-white/40 rounded-3xl shadow-2xl w-full max-w-sm md:max-w-md lg:max-w-lg max-h-[80vh] overflow-y-auto">
              <div className="flex items-center justify-between p-5 border-b border-white/30">
                <h2 className="text-lg font-bold text-gray-900">Record Vaccination</h2>
                <button
                  onClick={() => {
                    setShowRecordVaccination(false);
                    setVaccinationErrors({});
                  }}
                  className="w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
                >
                  <X className="w-4 h-4 text-gray-700" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">Batch <span className="text-red-700" aria-hidden="true">*</span></label>
                  <div className="relative">
                    <select
                      value={vaccinationForm.batch}
                      onChange={(e) => {
                        setVaccinationForm({ ...vaccinationForm, batch: e.target.value });
                        setVaccinationErrors((current) => ({ ...current, batch: '' }));
                      }}
                      aria-required="true"
                      aria-invalid={Boolean(vaccinationErrors.batch)}
                      aria-describedby={vaccinationErrors.batch ? 'vaccination-batch-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${vaccinationErrors.batch ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    >
                      <option value="">Select batch...</option>
                      {batches.map((b) => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </select>
                    {vaccinationErrors.batch && <AlertTriangle className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <InlineFieldError id="vaccination-batch-error" message={vaccinationErrors.batch} />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">Vaccine / Medication <span className="text-red-700" aria-hidden="true">*</span></label>
                  <div className="relative">
                    <select
                      value={vaccinationForm.vaccineType}
                      onChange={(e) => {
                        setVaccinationForm({ ...vaccinationForm, vaccineType: e.target.value });
                        setVaccinationErrors((current) => ({ ...current, vaccineType: '' }));
                      }}
                      aria-required="true"
                      aria-invalid={Boolean(vaccinationErrors.vaccineType)}
                      aria-describedby={vaccinationErrors.vaccineType ? 'vaccination-vaccine-type-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${vaccinationErrors.vaccineType ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    >
                      <option value="">Select vaccine...</option>
                      {SCHEDULED_VACCINE_NAMES.map((vaccineName) => (
                        <option key={vaccineName} value={vaccineName}>{vaccineName}</option>
                      ))}
                    </select>
                    {vaccinationErrors.vaccineType && <AlertTriangle className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <InlineFieldError id="vaccination-vaccine-type-error" message={vaccinationErrors.vaccineType} />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">
                    Doses Administered <span className="text-red-700" aria-hidden="true">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      min="1"
                      max="10000"
                      step="1"
                      value={vaccinationForm.doses}
                      onChange={(e) => {
                        setVaccinationForm({ ...vaccinationForm, doses: e.target.value });
                        setVaccinationErrors((current) => ({ ...current, doses: '' }));
                      }}
                      placeholder="12"
                      aria-required="true"
                      aria-invalid={Boolean(vaccinationErrors.doses)}
                      aria-describedby={vaccinationErrors.doses ? 'vaccination-doses-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${vaccinationErrors.doses ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    />
                    {vaccinationErrors.doses && <AlertTriangle className="absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <InlineFieldError id="vaccination-doses-error" message={vaccinationErrors.doses} />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">Date <span className="text-red-700" aria-hidden="true">*</span></label>
                  <div className="relative">
                    <input
                      type="date"
                      value={vaccinationForm.date}
                      onChange={(e) => {
                        setVaccinationForm({ ...vaccinationForm, date: e.target.value });
                        setVaccinationErrors((current) => ({ ...current, date: '' }));
                      }}
                      aria-required="true"
                      aria-invalid={Boolean(vaccinationErrors.date)}
                      aria-describedby={vaccinationErrors.date ? 'vaccination-date-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${vaccinationErrors.date ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    />
                    {vaccinationErrors.date && <AlertTriangle className="absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <InlineFieldError id="vaccination-date-error" message={vaccinationErrors.date} />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">Notes (optional)</label>
                  <textarea
                    value={vaccinationForm.notes}
                    onChange={(e) => setVaccinationForm({ ...vaccinationForm, notes: e.target.value })}
                    placeholder="e.g., Booster dose"
                    rows={3}
                    className="w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border border-white/50 text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all resize-none"
                  />
                </div>

                {!isOnline && (
                  <div className="text-xs text-gray-600 bg-yellow-50/50 p-2 rounded-lg">
                    Saved locally – will sync later
                  </div>
                )}

                <button
                  onClick={handleFormSubmit}
                  className="input-modal-submit w-full bg-gradient-to-r from-green-500 to-green-600 text-white font-bold py-4 rounded-xl shadow-lg active:scale-95 transition-transform"
                >
                  Save Vaccination
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Restock Vaccine Modal */}
        {showRestockVaccine && (
          <div className="fixed inset-0 z-50 flex items-center justify-center responsive-modal-overlay bg-black/50 backdrop-blur-sm p-4">
            <div className="input-modal vaccination-input-modal responsive-modal bg-white/30 backdrop-blur-xl border border-white/40 rounded-3xl shadow-2xl w-full max-w-sm md:max-w-md lg:max-w-lg max-h-[80vh] overflow-y-auto">
              <div className="flex items-center justify-between p-5 border-b border-white/30">
                <h2 className="text-lg font-bold text-gray-900">Restock Vaccine</h2>
                <button
                  onClick={() => { setShowRestockVaccine(false); setRestockErrors({}); }}
                  className="w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
                >
                  <X className="w-4 h-4 text-gray-700" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                {restockErrors.form && <p className="rounded-xl border border-red-300 bg-red-50/80 p-3 text-sm font-semibold text-red-700" role="alert">{restockErrors.form}</p>}
                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">Vaccine / Medication <span className="text-red-700" aria-hidden="true">*</span></label>
                  <div className="relative">
                    <select
                      value={restockForm.vaccineType}
                      onChange={(e) => {
                        setRestockForm({ ...restockForm, vaccineType: e.target.value });
                        setRestockErrors((current) => ({ ...current, vaccineType: '', form: '' }));
                      }}
                      aria-required="true"
                      aria-invalid={Boolean(restockErrors.vaccineType)}
                      aria-describedby={restockErrors.vaccineType ? 'restock-vaccine-type-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${restockErrors.vaccineType ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    >
                      <option value="">Select vaccine...</option>
                      {SCHEDULED_VACCINE_NAMES.map((vaccineName) => (
                        <option key={vaccineName} value={vaccineName}>{vaccineName}</option>
                      ))}
                    </select>
                    {restockErrors.vaccineType && <AlertTriangle className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <InlineFieldError id="restock-vaccine-type-error" message={restockErrors.vaccineType} />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">Doses Added <span className="text-red-700" aria-hidden="true">*</span></label>
                  <div className="relative">
                    <input
                      type="number"
                      min="1"
                      max="10000"
                      step="1"
                      value={restockForm.doses}
                      onChange={(e) => {
                        setRestockForm({ ...restockForm, doses: e.target.value });
                        setRestockErrors((current) => ({ ...current, doses: '', form: '' }));
                      }}
                      placeholder="50"
                      aria-required="true"
                      aria-invalid={Boolean(restockErrors.doses)}
                      aria-describedby={restockErrors.doses ? 'restock-doses-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${restockErrors.doses ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    />
                    {restockErrors.doses && <AlertTriangle className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <InlineFieldError id="restock-doses-error" message={restockErrors.doses} />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">Total Purchase Cost (₱) <span className="text-red-700" aria-hidden="true">*</span></label>
                  <div className="relative">
                    <input
                      type="number"
                      value={restockForm.totalCost}
                      onChange={(e) => {
                        setRestockForm({ ...restockForm, totalCost: e.target.value });
                        setRestockErrors((current) => ({ ...current, totalCost: '', form: '' }));
                      }}
                      placeholder="3250"
                      min="0"
                      step="0.01"
                      aria-required="true"
                      aria-invalid={Boolean(restockErrors.totalCost)}
                      aria-describedby={restockErrors.totalCost ? 'restock-total-cost-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${restockErrors.totalCost ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    />
                    {restockErrors.totalCost && <AlertTriangle className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <InlineFieldError id="restock-total-cost-error" message={restockErrors.totalCost} />
                  <p className="mt-1 text-xs text-gray-700">
                    {restockPricePerDose == null
                      ? 'Enter the receipt total; cost per dose is calculated from the doses added.'
                      : `Calculated cost: ₱${restockPricePerDose.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 6 })} per dose`}
                  </p>
                </div>
                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">Expiry Date <span className="text-red-700" aria-hidden="true">*</span></label>
                  <div className="relative">
                    <input
                      type="date"
                      min={formatLocalDate()}
                      value={restockForm.expiryDate}
                      onChange={(e) => {
                        setRestockForm({ ...restockForm, expiryDate: e.target.value });
                        setRestockErrors((current) => ({ ...current, expiryDate: '', form: '' }));
                      }}
                      aria-required="true"
                      aria-invalid={Boolean(restockErrors.expiryDate)}
                      aria-describedby={restockErrors.expiryDate ? 'restock-expiry-error' : undefined}
                      className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all pr-11 ${restockErrors.expiryDate ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                    />
                    {restockErrors.expiryDate && <AlertTriangle className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-red-600" aria-hidden="true" />}
                  </div>
                  <InlineFieldError id="restock-expiry-error" message={restockErrors.expiryDate} />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-gray-800 mb-2">Date of Purchase <span className="text-red-700" aria-hidden="true">*</span></label>
                  <input
                    type="date"
                    max={formatLocalDate()}
                    value={restockForm.purchaseDate}
                    onChange={(e) => {
                      setRestockForm({ ...restockForm, purchaseDate: e.target.value });
                      setRestockErrors((current) => ({ ...current, purchaseDate: '', form: '' }));
                    }}
                    aria-required="true"
                    aria-invalid={Boolean(restockErrors.purchaseDate)}
                    aria-describedby={restockErrors.purchaseDate ? 'restock-purchase-date-error' : undefined}
                    className={`w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border text-gray-900 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all ${restockErrors.purchaseDate ? 'border-red-500 ring-1 ring-red-400/60' : 'border-white/50'}`}
                  />
                  <InlineFieldError id="restock-purchase-date-error" message={restockErrors.purchaseDate} />
                </div>
                <button
                  onClick={handleRestock}
                  className="input-modal-submit w-full bg-gradient-to-r from-green-500 to-green-600 text-white font-bold py-4 rounded-xl shadow-lg active:scale-95 transition-transform"
                >
                  Record Purchase
                </button>
              </div>
            </div>
          </div>
        )}

        {vaccinationSaveError && (
          <div className="responsive-modal-overlay fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
            <section
              aria-describedby="vaccination-save-error-message"
              aria-labelledby="vaccination-save-error-title"
              aria-modal="true"
              className="responsive-modal w-full max-w-md rounded-3xl border border-white/40 bg-white/90 p-6 shadow-2xl backdrop-blur-xl"
              onKeyDown={(event) => { if (event.key === 'Escape') setVaccinationSaveError(''); }}
              role="alertdialog"
              tabIndex={-1}
            >
              <div className="flex items-start gap-3">
                <div className="mt-0.5 rounded-full bg-red-100 p-2 text-red-700">
                  <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h2 id="vaccination-save-error-title" className="text-lg font-bold text-gray-900">Unable to save vaccination</h2>
                  <p id="vaccination-save-error-message" className="mt-2 break-words text-sm leading-6 text-gray-700">{vaccinationSaveError}</p>
                </div>
              </div>
              <div className="mt-6 flex justify-end">
                <button
                  autoFocus
                  className="min-h-11 rounded-xl border px-5 py-2 font-semibold shadow-md shadow-green-900/20 transition hover:brightness-110 active:brightness-90 focus-visible:outline-2 focus-visible:outline-offset-2"
                  style={{ backgroundColor: '#166534', borderColor: '#14532d', color: '#ffffff' }}
                  onClick={() => setVaccinationSaveError('')}
                  type="button"
                >
                  Close
                </button>
              </div>
            </section>
          </div>
        )}
        <BottomNav active="Vaccination" />
      </div>
    </div>
  );
}