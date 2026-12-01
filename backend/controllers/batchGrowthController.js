import { collectPages } from '../services/pagination.js';
import { buildBatchGrowthHistory } from '../services/batchGrowthHistory.js';
import supabase from '../config/supabase.js';

const missingHistorySchemaCodes = new Set(['PGRST205', 'PGRST204', '42P01', '42703']);
const isDateOnly = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const createBatchGrowthHistoryHandler = ({ storage = supabase } = {}) => async (req, res) => {
  const ownerId = req.user?.id;
  if (!ownerId) return res.status(401).json({ success: false, message: 'Authentication is required.' });
  const fromDate = req.query?.from || null;
  const toDate = req.query?.to || null;
  if ((fromDate && !isDateOnly(fromDate)) || (toDate && !isDateOnly(toDate))
    || (fromDate && toDate && fromDate > toDate)) {
    return res.status(400).json({ success: false, message: 'Valid growth-history date bounds are required.' });
  }

  try {
    const batches = await collectPages(() => storage.from('pig_batches')
      .select('id,batch_code,pig_count,status')
      .eq('owner_id', ownerId)
      .order('id', { ascending: true }));
    const pigs = await collectPages(() => storage.from('pigs')
      .select('id,batch_id')
      .eq('owner_id', ownerId)
      .order('id', { ascending: true }));

    let history;
    try {
      history = await collectPages(() => {
        let query = storage.from('pig_weight_history')
          .select('id,pig_id,weigh_in_date,age_days,recorded_weight,is_baseline,baseline_source,record_source,created_at')
          .eq('owner_id', ownerId);
        if (fromDate) query = query.gte('weigh_in_date', fromDate);
        if (toDate) query = query.lte('weigh_in_date', toDate);
        return query
          .order('weigh_in_date', { ascending: true })
          .order('created_at', { ascending: true })
          .order('id', { ascending: true });
      });
    } catch (error) {
      if (!missingHistorySchemaCodes.has(error.code)) throw error;
      return res.status(200).json({
        success: true,
        available: false,
        message: 'Pig growth history is unavailable. Apply the pig weight-history migrations to enable this chart.',
        batches: [],
        data: [],
      });
    }

    return res.status(200).json({
      success: true,
      available: true,
      ...buildBatchGrowthHistory({ batches, pigs, history, fromDate, toDate }),
    });
  } catch {
    return res.status(500).json({ success: false, message: 'Batch growth history is temporarily unavailable.' });
  }
};

export const getBatchGrowthHistory = createBatchGrowthHistoryHandler();
