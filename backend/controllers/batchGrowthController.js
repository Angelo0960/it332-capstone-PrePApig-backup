import { collectPages } from '../services/pagination.js';
import { buildBatchGrowthHistory } from '../services/batchGrowthHistory.js';
import supabase from '../config/supabase.js';

const missingHistorySchemaCodes = new Set(['PGRST205', 'PGRST204', '42P01', '42703']);

export const createBatchGrowthHistoryHandler = ({ storage = supabase } = {}) => async (req, res) => {
  const ownerId = req.user?.id;
  if (!ownerId) return res.status(401).json({ success: false, message: 'Authentication is required.' });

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
      history = await collectPages(() => storage.from('pig_weight_history')
        .select('id,pig_id,weigh_in_date,recorded_weight,is_baseline,baseline_source,record_source,created_at')
        .eq('owner_id', ownerId)
        .order('weigh_in_date', { ascending: true })
        .order('created_at', { ascending: true })
        .order('id', { ascending: true }));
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
      ...buildBatchGrowthHistory({ batches, pigs, history }),
    });
  } catch {
    return res.status(500).json({ success: false, message: 'Batch growth history is temporarily unavailable.' });
  }
};

export const getBatchGrowthHistory = createBatchGrowthHistoryHandler();
