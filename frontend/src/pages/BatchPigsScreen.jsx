import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Plus, Trash2, Pencil, X, CircleDollarSign, Eye } from 'lucide-react';
import backgroundImage from '../../src/assets/Gemini_Generated_Image_o4e5bbo4e5bbo4e5.webp';
import BottomNav from '../components/BottomNav';
import PigWeightHistoryTable from '../components/PigWeightHistoryTable.js';
// ─── IMPORT FROM CENTRAL api.js ───────────────────────────────
import { API_BASE, getAuthHeaders } from '../api.js';
import { getUserCacheKey } from '../utils/cache.js';
import { buildBatchDisplayNames } from '../utils/batchNames.js';
import { shouldDisplayRecordNote } from '../utils/recordNotes.js';
import { useConfirmation } from '../components/ConfirmationDialog.jsx';
import { notifyFinancialDataChanged } from '../utils/financialRefresh.js';
// ────────────────────────────────────────────────────────────────

const DEFAULT_LIVEWEIGHT_PRICE_PER_KG = 170;

export default function BatchPigsScreen() {
  const confirm = useConfirmation();
  const navigate = useNavigate();
  const { batchId } = useParams();
  const [loading, setLoading] = useState(true);
  const [pigs, setPigs] = useState([]);
  const [batchName, setBatchName] = useState('');
  const [liveWeightPrice, setLiveWeightPrice] = useState(DEFAULT_LIVEWEIGHT_PRICE_PER_KG);
  const [error, setError] = useState(null);
  const [registrationNotice, setRegistrationNotice] = useState(null);

  // Modal states
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showSellModal, setShowSellModal] = useState(false);
  const [historyPig, setHistoryPig] = useState(null);
  const [isSelling, setIsSelling] = useState(false);
  const [isUpdatingPig, setIsUpdatingPig] = useState(false);
  const [editingPig, setEditingPig] = useState(null);

  // Form states
  const [newPig, setNewPig] = useState({ weight: '', health_status: 'Healthy', notes: '' });
  const [editPig, setEditPig] = useState({ weight: '', notes: '' });
  const [saleForm, setSaleForm] = useState({ sale_date: new Date().toISOString().slice(0, 10), revenue: '', buyer: '', notes: '' });

  // Fetch pigs and batch metadata together, hydrating cached pigs first.
  const fetchPigs = async () => {
    const cacheKey = `prepapig:pigs:${getUserCacheKey()}:${batchId}`;
    const batchCacheKey = `prepapig:pig-batch:${getUserCacheKey()}:${batchId}`;
    let renderedCache = false;
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
      const cachedBatch = JSON.parse(localStorage.getItem(batchCacheKey) || 'null');
      if (Array.isArray(cached)) {
        setPigs(cached);
        if (cachedBatch) {
          setBatchName(cachedBatch.displayName || 'Batch');
          const cachedPrice = Number(cachedBatch.sale_price_per_kg);
          if (cachedPrice > 0) setLiveWeightPrice(cachedPrice);
        }
        setLoading(false);
        renderedCache = true;
      }
    } catch {
      localStorage.removeItem(cacheKey);
    }

    setError(null);
    try {
      const [res, batchesRes] = await Promise.all([
        fetch(`${API_BASE}/pigs/batch/${batchId}/pigs`, { headers: getAuthHeaders() }),
        fetch(`${API_BASE}/pigs/all?all=true`, { headers: getAuthHeaders() }),
      ]);
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.message || 'Failed to fetch pigs');
      if (!json?.success) throw new Error(json?.message || 'Failed to fetch pigs');
      const nextPigs = json.data || [];
      const batchesJson = batchesRes.ok ? await batchesRes.json() : null;
      const displayNames = buildBatchDisplayNames(batchesJson?.success ? batchesJson.data || [] : []);
      const displayName = displayNames.get(String(json.batch?.id || batchId)) || 'Batch';
      setPigs(nextPigs);
      setBatchName(displayName);
      const selectedPrice = Number(localStorage.getItem(`prepapig:${getUserCacheKey()}:selected-price-per-kg`));
      const batchPrice = Number(json.batch?.sale_price_per_kg);
      setLiveWeightPrice(selectedPrice > 0 ? selectedPrice : batchPrice > 0 ? batchPrice : DEFAULT_LIVEWEIGHT_PRICE_PER_KG);
      localStorage.setItem(cacheKey, JSON.stringify(nextPigs));
      localStorage.setItem(batchCacheKey, JSON.stringify({ ...(json.batch || {}), displayName }));
    } catch (err) {
      if (!renderedCache) setError(err.message);
    } finally {
      if (!renderedCache) setLoading(false);
    }
  };

  useEffect(() => {
    const refreshAfterSync = () => { void fetchPigs(); };
    fetchPigs();
    window.addEventListener('prepapig:offline-sync-complete', refreshAfterSync);
    return () => window.removeEventListener('prepapig:offline-sync-complete', refreshAfterSync);
  }, [batchId]);

  // Add pig
  const handleAddPig = async () => {
    if (!newPig.weight) {
      alert('Weight is required');
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/pigs/pig`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          batch_id: batchId,
          weight: parseFloat(newPig.weight),
          health_status: newPig.health_status || 'Healthy',
          notes: newPig.notes || '',
        }),
      });
      if (!res.ok) throw new Error('Failed to add pig');
      const json = await res.json();
      if (json.success) {
        setRegistrationNotice(json.queued
          ? { pending: true }
          : json.data?.pig_identifier ? { identifier: json.data.pig_identifier } : null);
        if (json.queued && json.data) {
          setPigs((current) => {
            const nextPigs = [json.data, ...current];
            localStorage.setItem(`prepapig:pigs:${getUserCacheKey()}:${batchId}`, JSON.stringify(nextPigs));
            return nextPigs;
          });
        } else {
          await fetchPigs();
        }
        if (!json.queued) notifyFinancialDataChanged();
        setShowAddModal(false);
        setNewPig({ weight: '', health_status: 'Healthy', notes: '' });
      } else {
        throw new Error(json.message);
      }
    } catch (err) {
      alert('Error adding pig: ' + err.message);
    }
  };

  // Edit pig
  const handleEditPig = (pig) => {
    setEditingPig(pig);
    setEditPig({
      weight: pig.weight.toString(),
      notes: pig.notes || '',
    });
    setShowEditModal(true);
  };

  const handleUpdatePig = async () => {
    if (!editPig.weight) {
      alert('Weight is required');
      return;
    }
    setIsUpdatingPig(true);
    try {
      const res = await fetch(`${API_BASE}/pigs/pig/${editingPig.id}`, {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          weight: parseFloat(editPig.weight),
          notes: editPig.notes || '',
        }),
      });
      if (!res.ok) throw new Error('Failed to update pig');
      const json = await res.json();
      if (json.success) {
        if (json.queued) {
          setPigs((current) => {
            const nextPigs = current.map((pig) => (
              String(pig.id) === String(json.data.id)
                ? { ...pig, ...json.data, weight_history: pig.weight_history || [] }
                : pig
            ));
            localStorage.setItem('prepapig:pigs:' + getUserCacheKey() + ':' + batchId, JSON.stringify(nextPigs));
            return nextPigs;
          });
        } else {
          await fetchPigs();
        }
        if (json.batch) {
          const batchCacheKey = `prepapig:pig-batch:${getUserCacheKey()}:${batchId}`;
          const cachedBatch = JSON.parse(localStorage.getItem(batchCacheKey) || '{}');
          localStorage.setItem(batchCacheKey, JSON.stringify({ ...cachedBatch, ...json.batch, displayName: batchName }));
        }
        if (!json.queued) notifyFinancialDataChanged();
        setShowEditModal(false);
        setEditingPig(null);
        setEditPig({ weight: '', notes: '' });
      } else {
        throw new Error(json.message);
      }
    } catch (err) {
      alert('Error updating pig: ' + err.message);
    } finally {
      setIsUpdatingPig(false);
    }
  };

  // Delete pig
  const handleDeletePig = async (pigId) => {
    if (!await confirm({ title: 'Delete pig?', message: 'Are you sure you want to delete this pig?', confirmLabel: 'Delete pig', destructive: true })) return;
    try {
      const res = await fetch(`${API_BASE}/pigs/pig/${pigId}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (!res.ok) throw new Error('Failed to delete pig');
      const json = await res.json();
      if (json.success) {
        if (json.queued) {
          setPigs((current) => {
            const nextPigs = current.filter((pig) => String(pig.id) !== String(pigId));
            localStorage.setItem(`prepapig:pigs:${getUserCacheKey()}:${batchId}`, JSON.stringify(nextPigs));
            return nextPigs;
          });
        } else {
          await fetchPigs();
        }
        if (!json.queued) notifyFinancialDataChanged();
      } else {
        throw new Error(json.message);
      }
    } catch (err) {
      alert('Error deleting pig: ' + err.message);
    }
  };

  const totalWeight = pigs.reduce((sum, p) => sum + p.weight, 0);
  const avgWeight = pigs.length > 0 ? totalWeight / pigs.length : 0;

  const handleSellBatch = async () => {
    const revenue = Number(saleForm.revenue);
    if (!saleForm.sale_date || !Number.isFinite(revenue) || revenue < 0) {
      alert('Enter a valid sale date and total sale proceeds.');
      return;
    }
    setIsSelling(true);
    try {
      const res = await fetch(`${API_BASE}/sales`, {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batch_id: batchId,
          harvest_date: saleForm.sale_date,
          pig_count: pigs.length,
          total_weight_kg: Number(totalWeight.toFixed(2)),
          sale_date: saleForm.sale_date,
          revenue,
          buyer: saleForm.buyer || null,
          notes: saleForm.notes || null,
          delete_batch: true,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.message || 'Failed to record batch sale');
      notifyFinancialDataChanged();
      setShowSellModal(false);
      setSaleForm({ sale_date: new Date().toISOString().slice(0, 10), revenue: '', buyer: '', notes: '' });
      alert(json.needsReview
        ? 'The sale outcome is unclear. Check sales history before retrying.'
        : json.queued
          ? 'Batch sale saved on this device; waiting to sync.'
          : 'Batch sale recorded successfully. The batch was retained as Sold history.');
      navigate('/');
    } catch (err) {
      alert('Error recording batch sale: ' + err.message);
    } finally {
      setIsSelling(false);
    }
  };

  const openSellModal = () => {
    setSaleForm((current) => ({ ...current, revenue: (totalWeight * liveWeightPrice).toFixed(2) }));
    setShowSellModal(true);
  };

  return (
    <div className="dashboard-theme mobile-screen-shell w-full relative overflow-hidden flex flex-col">
      <div className="absolute inset-0">
        <img src={backgroundImage} alt="Farm Background" className="w-full h-full object-cover saturate-[0.65] brightness-[0.9] blur-[2px]" />
      </div>
      <div className="absolute inset-0 bg-gradient-to-br from-[#F4F7F5]/80 via-[#EDF3EF]/72 to-[#DCE9E1]/76" />

      <div className="relative z-10 flex flex-col flex-1 min-h-0">
        {/* Header */}
        <div className="px-4 md:px-8 lg:px-12 pt-3 pb-2 flex items-center gap-3">
          <button
            onClick={() => navigate(-1)}
            className="w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
          >
            <ArrowLeft className="w-4 h-4 text-gray-700" />
          </button>
          <h1 className="text-xl font-bold text-gray-900">
            {batchName} – Pigs
            <span className="text-sm font-normal ml-2 text-gray-600">({pigs.length} pigs)</span>
          </h1>
          <div className="flex-1" />
          <button
            onClick={() => setShowAddModal(true)}
            className="bg-gradient-to-r from-green-500 to-green-600 text-white font-bold px-4 py-2 rounded-xl shadow-lg active:scale-95 transition-transform flex items-center gap-1"
          >
            <Plus className="w-4 h-4" /> Add
          </button>
          <button
            onClick={openSellModal}
            disabled={pigs.length === 0}
            className="bg-gradient-to-r from-pink-500 to-pink-600 text-white font-bold px-4 py-2 rounded-xl shadow-lg active:scale-95 transition-transform flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <CircleDollarSign className="w-4 h-4" /> Sell Batch
          </button>
        </div>

        {/* Summary */}
        <div className="order-2 px-4 md:px-8 lg:px-12 mb-4">
          <div className="bg-white/20 backdrop-blur-lg rounded-2xl border border-white/30 p-4 shadow-lg flex justify-around">
            <div className="text-center">
              <div className="text-xs text-gray-600">Total Weight</div>
              <div className="text-lg font-bold text-gray-900">{totalWeight.toFixed(2)} kg</div>
            </div>
            <div className="text-center">
              <div className="text-xs text-gray-600">Avg Weight</div>
              <div className="text-lg font-bold text-gray-900">{avgWeight.toFixed(2)} kg</div>
            </div>
            <div className="text-center">
              <div className="text-xs text-gray-600">Count</div>
              <div className="text-lg font-bold text-gray-900">{pigs.length}</div>
            </div>
          </div>
        </div>

        {/* Pig List */}
        <div className="order-1 flex-1 min-h-0 overflow-y-auto mobile-page-content px-4 md:px-8 lg:px-12 pb-24">
          {registrationNotice && (
            <div role="status" className="mb-3 rounded-xl border border-green-700/20 bg-green-100/70 px-3 py-2 text-sm text-green-900">
              {registrationNotice.identifier ? (
                <p className="m-0">Pig registered: <span className="pig-identifier-display">{registrationNotice.identifier}</span></p>
              ) : (
                <p className="m-0">Pig saved offline. Its Pig ID will appear after sync.</p>
              )}
            </div>
          )}
          <h2 className="text-lg font-bold text-gray-900 mb-3">Pigs</h2>
          {loading ? (
            <div className="flex items-center justify-center h-40 text-gray-600">Loading...</div>
          ) : error ? (
            <div className="bg-red-100/20 border border-red-300/50 rounded-xl p-4 text-red-700">
              <p>{error}</p>
              <button onClick={fetchPigs} className="mt-2 underline">
                Retry
              </button>
            </div>
          ) : pigs.length === 0 ? (
            <div className="text-center py-20 text-gray-500">No pigs in this batch yet.</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {pigs.map((pig) => (
                <div
                  key={pig.id}
                  className="bg-white/20 backdrop-blur-lg rounded-2xl border border-white/30 p-4 shadow-lg flex flex-col"
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="font-semibold text-gray-900">{pig.weight} kg</div>
                      <div className="mt-1">
                        <span className="text-xs text-gray-700">Pig ID </span>
                        {pig.pig_identifier
                          ? <span className="pig-identifier-display">{pig.pig_identifier}</span>
                          : <span className="text-xs text-gray-600">pending sync</span>}
                      </div>
                      <div className="text-xs text-gray-600">
                        Health:{' '}
                        <span
                          className={`font-medium ${
                            pig.health_status === 'Healthy' ? 'text-green-600' : 'text-yellow-600'
                          }`}
                        >
                          {pig.health_status}
                        </span>
                      </div>
                      {shouldDisplayRecordNote(pig.notes) && <div className="text-xs text-gray-500 mt-1">📝 {pig.notes}</div>}
                    </div>
                    <div className="flex gap-1">
                      <button
                        onClick={() => handleEditPig(pig)}
                        className="w-7 h-7 rounded-full bg-blue-100/80 flex items-center justify-center hover:bg-blue-200 transition-all"
                        title="Edit"
                      >
                        <Pencil className="w-3 h-3 text-blue-600" />
                      </button>
                      <button
                        onClick={() => handleDeletePig(pig.id)}
                        className="w-7 h-7 rounded-full bg-red-100/80 flex items-center justify-center hover:bg-red-200 transition-all"
                        title="Delete"
                      >
                        <Trash2 className="w-3 h-3 text-red-600" />
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setHistoryPig(pig)}
                    className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-xl border border-green-700/20 bg-green-100/70 px-3 py-2 text-sm font-semibold text-green-800 hover:bg-green-200/80 transition-colors"
                  >
                    <Eye className="w-4 h-4" /> View history
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <BottomNav active="" />
      </div>

      {/* Add Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center responsive-modal-overlay bg-black/50 backdrop-blur-sm p-4">
          <div className="input-modal responsive-modal bg-white/30 backdrop-blur-xl border border-white/40 rounded-3xl shadow-2xl w-full max-w-sm md:max-w-md lg:max-w-lg max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between p-5 border-b border-white/30">
              <h2 className="text-lg font-bold text-gray-900">Add Pig</h2>
              <button
                onClick={() => setShowAddModal(false)}
                className="w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
              >
                <X className="w-4 h-4 text-gray-700" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label className="block text-sm font-semibold text-gray-800 mb-2">Weight (kg)</label>
                <input
                  type="number"
                  value={newPig.weight}
                  onChange={(e) => setNewPig({ ...newPig, weight: e.target.value })}
                  placeholder="25.5"
                  step="0.1"
                  className="w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border border-white/50 text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all"
                />
              </div>
              <div className="rounded-xl border border-white/40 bg-white/25 px-3 py-2">
                <label className="block text-sm font-semibold text-gray-800">Pig ID format</label>
                <div className="pig-identifier-display">PIG-BBB-NNN</div>
                <p className="text-xs text-gray-600 mt-1">Generated automatically when this pig is saved.</p>
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-800 mb-2">
                  Health Status
                </label>
                <select
                  value={newPig.health_status}
                  onChange={(e) => setNewPig({ ...newPig, health_status: e.target.value })}
                  className="w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border border-white/50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all"
                >
                  <option value="Healthy">Healthy</option>
                  <option value="Sick">Sick</option>
                  <option value="Recovering">Recovering</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-800 mb-2">Notes</label>
                <textarea
                  value={newPig.notes}
                  onChange={(e) => setNewPig({ ...newPig, notes: e.target.value })}
                  rows={2}
                  className="w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border border-white/50 text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all resize-none"
                  placeholder="Any notes..."
                />
              </div>
              <button
                onClick={handleAddPig}
                className="input-modal-submit w-full bg-gradient-to-r from-green-500 to-green-600 text-white font-bold py-4 rounded-xl shadow-lg active:scale-95 transition-transform"
              >
                Add Pig
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {showEditModal && editingPig && (
        <div className="fixed inset-0 z-50 flex items-center justify-center responsive-modal-overlay bg-black/50 backdrop-blur-sm p-4">
          <div className="input-modal responsive-modal bg-white/30 backdrop-blur-xl border border-white/40 rounded-3xl shadow-2xl w-full max-w-sm md:max-w-md lg:max-w-lg max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between p-5 border-b border-white/30">
              <h2 className="text-lg font-bold text-gray-900">Edit Pig</h2>
              <button
                onClick={() => {
                  setShowEditModal(false);
                  setEditingPig(null);
                }}
                className="w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-[4px_4px_8px_rgba(0,0,0,0.15),-4px_-4px_8px_rgba(255,255,255,0.7)] active:shadow-[inset_2px_2px_4px_rgba(0,0,0,0.15),inset_-2px_-2px_4px_rgba(255,255,255,0.7)] transition-all"
              >
                <X className="w-4 h-4 text-gray-700" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="rounded-xl border border-white/40 bg-white/25 px-3 py-2">
                <div className="text-sm font-semibold text-gray-800">Pig ID</div>
                {editingPig.pig_identifier
                  ? <div className="pig-identifier-display">{editingPig.pig_identifier}</div>
                  : <div className="text-sm text-gray-600">Pending sync</div>}
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-800 mb-2">Weight (kg)</label>
                <input
                  type="number"
                  value={editPig.weight}
                  onChange={(e) => setEditPig({ ...editPig, weight: e.target.value })}
                  step="0.1"
                  className="w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border border-white/50 text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-800 mb-2">Notes</label>
                <textarea
                  value={editPig.notes}
                  onChange={(e) => setEditPig({ ...editPig, notes: e.target.value })}
                  rows={2}
                  className="w-full px-4 py-3 rounded-xl bg-white/40 backdrop-blur-lg border border-white/50 text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-green-500/50 transition-all resize-none"
                />
              </div>
              <button
                onClick={handleUpdatePig}
                disabled={isUpdatingPig}
                className="input-modal-submit w-full bg-gradient-to-r from-blue-500 to-blue-600 text-white font-bold py-4 rounded-xl shadow-lg active:scale-95 transition-transform"
              >
                {isUpdatingPig ? 'Saving...' : 'Update'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Per-pig weight history modal */}
      {historyPig && (
        <div className="fixed inset-0 z-50 flex items-center justify-center responsive-modal-overlay bg-black/50 backdrop-blur-sm p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="pig-history-title"
            className="responsive-modal responsive-modal-wide bg-white/95 backdrop-blur-xl border border-white/60 rounded-3xl shadow-2xl w-full max-h-[85vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between p-4 sm:p-5 border-b border-gray-200">
              <div>
                <h2 id="pig-history-title" className="text-lg font-bold text-gray-900">Weight history</h2>
                <p className="text-sm text-gray-600">
                  Pig ID{' '}
                  {historyPig.pig_identifier
                    ? <span className="pig-identifier-display">{historyPig.pig_identifier}</span>
                    : <span className="text-gray-500">pending sync</span>}
                  {' · '}{historyPig.weight} kg current
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryPig(null)}
                aria-label="Close weight history"
                className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center hover:bg-gray-200"
              >
                <X className="w-4 h-4 text-gray-700" />
              </button>
            </div>
            <div className="p-3 sm:p-5">
              <PigWeightHistoryTable pig={historyPig} />
            </div>
          </section>
        </div>
      )}

      {/* Sell Batch Modal */}
      {showSellModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center responsive-modal-overlay bg-black/50 backdrop-blur-sm p-4">
          <div className="input-modal responsive-modal bg-white/30 backdrop-blur-xl border border-white/40 rounded-3xl shadow-2xl w-full max-w-sm md:max-w-md lg:max-w-lg max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between p-5 border-b border-white/30">
              <div>
                <h2 className="text-lg font-bold text-gray-900">Sell {batchName}</h2>
                <p className="text-xs text-gray-700 mt-1">{pigs.length} pigs · {totalWeight.toFixed(2)} kg total</p>
              </div>
              <button onClick={() => setShowSellModal(false)} className="w-8 h-8 rounded-full bg-white/30 backdrop-blur-lg flex items-center justify-center shadow-lg">
                <X className="w-4 h-4 text-gray-700" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-gray-700">This records the completed batch sale using the current individual-pig count and total weight.</p>
              <label className="block text-sm font-semibold text-gray-800">Sale date
                <input type="date" value={saleForm.sale_date} onChange={(e) => setSaleForm({ ...saleForm, sale_date: e.target.value })} className="w-full mt-2 px-4 py-3 rounded-xl bg-white/40 border border-white/50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-pink-500/50" />
              </label>
              <label className="block text-sm font-semibold text-gray-800">Estimated total proceeds (PHP)
                <input type="number" min="0" step="0.01" value={saleForm.revenue} onChange={(e) => setSaleForm({ ...saleForm, revenue: e.target.value })} placeholder="0.00" className="w-full mt-2 px-4 py-3 rounded-xl bg-white/40 border border-white/50 text-gray-900 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-pink-500/50" />
                <span className="block mt-1 text-[11px] font-normal text-gray-700">{totalWeight.toFixed(2)} kg × ₱{liveWeightPrice.toFixed(2)}/kg liveweight. Adjust to the buyer's actual offer if needed.</span>
              </label>
              <label className="block text-sm font-semibold text-gray-800">Buyer (optional)
                <input type="text" value={saleForm.buyer} onChange={(e) => setSaleForm({ ...saleForm, buyer: e.target.value })} className="w-full mt-2 px-4 py-3 rounded-xl bg-white/40 border border-white/50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-pink-500/50" />
              </label>
              <label className="block text-sm font-semibold text-gray-800">Notes (optional)
                <textarea rows={2} value={saleForm.notes} onChange={(e) => setSaleForm({ ...saleForm, notes: e.target.value })} className="w-full mt-2 px-4 py-3 rounded-xl bg-white/40 border border-white/50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-pink-500/50 resize-none" />
              </label>
              <button onClick={handleSellBatch} disabled={isSelling} className="input-modal-submit w-full bg-gradient-to-r from-pink-500 to-pink-600 text-white font-bold py-4 rounded-xl shadow-lg active:scale-95 transition-transform disabled:opacity-60">
                {isSelling ? 'Saving...' : 'Record Batch Sale'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}