import { collectPages, pagination } from '../services/pagination.js';
import { attachWeightHistoryToPigs } from '../services/pigWeightHistory.js';
import supabase from '../config/supabase.js';

const mutatePig = async (ownerId, action, pigId, pig) => {
    const { data, error } = await supabase.rpc('mutate_pig_and_sync_batch', {
        p_owner_id: ownerId,
        p_action: action,
        p_pig_id: pigId,
        p_pig: pig,
    });

    if (error) {
        if (error.code === 'P0001' && /not found/i.test(String(error.message || ''))) error.statusCode = 404;

        if (error.code === 'PGRST202' || error.code === '42883') {
            error.statusCode = 503;
            error.message = 'Atomic pig mutation migration is not configured. Run backend/config/migrations/20261102_atomic_sales_and_pig_aggregates.sql in Supabase SQL Editor, then retry.';
        }

        throw error;
    }

    return data;
};

// ===== BATCH CRUD =====
export const getNextBatchId = async (req, res) => {
    try {
        const ownerId = req.user?.id;

        if (!ownerId) {
            return res.status(401).json({
                success: false,
                message: 'Authentication required.'
            });
        }

        const { data, error } = await supabase
            .from('pig_identifier_batch_counters')
            .select('last_batch_number')
            .eq('scope_owner_id', ownerId)
            .maybeSingle();

        if (error) {
            console.error('Batch counter query failed:', {
                code: error.code,
                message: error.message,
                details: error.details,
                hint: error.hint
            });

            throw error;
        }

        const lastNumber = Number(data?.last_batch_number ?? 0);
        const nextNumber = lastNumber + 1;

        if (!Number.isInteger(lastNumber) || lastNumber < 0) {
            throw new Error('Invalid batch counter.');
        }

        if (nextNumber > 999) {
            return res.status(409).json({
                success: false,
                message: 'Batch ID sequence exhausted.'
            });
        }

        res.setHeader('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            data: {
                batch_number: nextNumber,
                batch_code: `Batch-${String(nextNumber).padStart(2, '0')}`,
                pig_id_prefix: `PIG-${String(nextNumber).padStart(3, '0')}`
            }
        });

    } catch (error) {
        console.error('Error fetching next batch ID:', error);

        return res.status(500).json({
            success: false,
            message: 'Unable to retrieve next batch ID.'
        });
    }
};

export const createBatch = async (req, res) => {
    try {
        const {
            pig_count,
            breed,
            start_weight,
            current_weight,
            sale_price_per_kg,
            age_on_acquisition,
            date_acquired,
            status
        } = req.body;

        const owner_id = req.user.id;
        const baseBatch = {
            pig_count, breed, start_weight, current_weight,
            sale_price_per_kg: sale_price_per_kg ?? null,
            age_on_acquisition: age_on_acquisition ?? 0,
            date_acquired, status,
        };

        // Keep a legacy code for databases awaiting the Pig ID migration; once
        // installed, the database counter replaces it with the authoritative code.
        let newBatch;
        let batchError;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const existingBatches = await collectPages(() => supabase
                .from('pig_batches')
                .select('batch_code')
                .eq('owner_id', owner_id));
            const maxNumber = (existingBatches || []).reduce((max, batch) => {
                const match = String(batch.batch_code || '').trim().match(/^(?:batch-?)?(\d+)$/i);
                return match ? Math.max(max, Number(match[1])) : max;
            }, 0);
            const payload = {
                ...baseBatch,
                batch_code: `Batch-${String(maxNumber + 1).padStart(2, '0')}`,
            };
            const result = await supabase.rpc('create_batch_with_pigs', {
                p_owner_id: owner_id,
                p_batch: payload,
            });
            newBatch = result.data;
            batchError = result.error;
            if (!batchError) break;
            const isCodeConflict = batchError.code === '23505'
                && String(batchError.message || '').toLowerCase().includes('batch_code');
            if (!isCodeConflict) break;
        }
        if (batchError) throw batchError;

        res.status(201).json({
            success: true,
            data: newBatch,
        });
    } catch (error) {
        console.error('Error creating batch:', error);
        res.status(500).json({
            success: false,
            message: error.message,
            details: error.details || null,
        });
    }
};

export const getAllBatches = async (req, res) => {
    try {
        const makeQuery = () => {
            let query = supabase
            .from('pig_batches')
            .select('id,batch_code,pig_count,breed,start_weight,current_weight,sale_price_per_kg,age_on_acquisition,date_acquired,status,created_at')
            .eq('owner_id', req.user.id);
            if (req.query.available === 'true') query = query.or('status.eq.Active,status.is.null');
            return query.order('created_at', { ascending: false });
        };

        const all = req.query.all === 'true';
        const batches = all
            ? await collectPages(makeQuery)
            : await (async () => {
                const { limit, offset } = pagination(req.query);
                const { data, error } = await makeQuery().order('id', { ascending: false }).range(offset, offset + limit - 1);
                if (error) throw error;
                return data || [];
            })();

        res.status(200).json({
            success: true,
            ...(all ? {} : { pagination: pagination(req.query) }),
            count: batches.length,
            data: batches
        });
    } catch (error) {
        console.error('Error fetching batches:', error);
        res.status(error.status || 500).json({
            success: false,
            message: error.message
        });
    }
};

export const getBatchFinancialSummary = async (req, res) => {
    try {
        const { data: batches, error: batchesError } = await supabase
            .from('pig_batches')
            .select('id,sale_price_per_kg,current_weight')
            .eq('owner_id', req.user.id);
        if (batchesError) throw batchesError;

        const batchIds = (batches || []).map((batch) => batch.id);
        if (batchIds.length === 0) return res.json({ success: true, data: [] });

        const [expensesResult, feedsResult, vaccinationsResult] = await Promise.all([
            supabase.from('expenses').select('batch_id,amount').eq('owner_id', req.user.id).in('batch_id', batchIds),
            supabase.from('feed_records').select('batch_id,quantity_kg,unit_price_at_usage').eq('owner_id', req.user.id).in('batch_id', batchIds),
            supabase.from('vaccination_records').select('batch_id,dosage,price_per_dose_at_usage').eq('owner_id', req.user.id).in('batch_id', batchIds),
        ]);
        const failed = [expensesResult, feedsResult, vaccinationsResult]
            .find((result) => result.error);
        if (failed) throw failed.error;

        const price = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
        const totals = new Map(batchIds.map((id) => [id, 0]));
        const unavailable = new Map(batchIds.map((id) => [id, new Set()]));
        for (const expense of expensesResult.data || []) totals.set(expense.batch_id, totals.get(expense.batch_id) + Number(expense.amount));
        const addSnapshotCosts = (records, snapshotField, quantityField, category) => {
            for (const record of records || []) {
                const unitPrice = price(record[snapshotField]);
                const quantity = price(record[quantityField]);
                if (unitPrice == null || quantity == null) {
                    unavailable.get(record.batch_id).add(category);
                } else {
                    totals.set(record.batch_id, totals.get(record.batch_id) + quantity * unitPrice);
                }
            }
        };
        addSnapshotCosts(feedsResult.data, 'unit_price_at_usage', 'quantity_kg', 'feed');
        addSnapshotCosts(vaccinationsResult.data, 'price_per_dose_at_usage', 'dosage', 'vaccine');

        res.json({
            success: true,
            data: batches.map((batch) => ({
                batch_id: batch.id,
                current_weight: Number(batch.current_weight) || 0,
                sale_price_per_kg: Number(batch.sale_price_per_kg) || null,
                total_expenses: unavailable.get(batch.id).size ? null : Math.round(totals.get(batch.id) * 100) / 100,
                costs_available: unavailable.get(batch.id).size === 0,
                unavailable_costs: [...unavailable.get(batch.id)],
            })),
        });
    } catch (error) {
        console.error('Error fetching batch financial summary:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

export const getBatchById = async (req, res) => {
    try {
        const { id } = req.params;

        const { data, error } = await supabase
            .from('pig_batches')
            .select('*')
            .eq('id', id)
            .eq('owner_id', req.user.id)
            .single();

        if (error) throw error;

        res.status(200).json({
            success: true,
            data
        });
    } catch (error) {
        console.error('Error fetching batch:', error);
        res.status(404).json({
            success: false,
            message: error.message
        });
    }
};

export const updateBatch = async (req, res) => {
    try {
        const { id } = req.params;
        const {
            batch_code,
            pig_count,
            breed,
            start_weight,
            current_weight,
            sale_price_per_kg,
            age_on_acquisition,
            date_acquired,
            status
        } = req.body;

        const { data: pigs, error: pigsError } = await supabase
            .from('pigs')
            .select('id')
            .eq('batch_id', id)
            .eq('owner_id', req.user.id);
        if (pigsError) throw pigsError;
        const actualPigCount = pigs?.length || 0;
        if (pig_count !== undefined && Number(pig_count) !== actualPigCount) {
            return res.status(409).json({
                success: false,
                message: `Pig count must match the ${actualPigCount} individual pigs in this batch. Add or remove individual pigs instead.`,
            });
        }

        const { data, error } = await supabase
            .from('pig_batches')
            .update({
                batch_code,
                breed,
                start_weight,
                current_weight,
                sale_price_per_kg: sale_price_per_kg,
                age_on_acquisition,
                date_acquired,
                status,
                pig_count: actualPigCount,
            })
            .eq('id', id)
            .eq('owner_id', req.user.id)
            .select();

        if (error) throw error;

        res.status(200).json({
            success: true,
            message: 'Batch updated successfully',
            data
        });
    } catch (error) {
        console.error('Error updating batch:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export const deleteBatch = async (req, res) => {
    try {
        const { id } = req.params;

        const { error } = await supabase
            .from('pig_batches')
            .delete()
            .eq('id', id)
            .eq('owner_id', req.user.id);

        if (error) throw error;

        res.status(200).json({
            success: true,
            message: 'Batch deleted successfully'
        });
    } catch (error) {
        console.error('Error deleting batch:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export const getActiveBatches = async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('pig_batches')
            .select('*')
            .eq('status', 'Active')
            .eq('owner_id', req.user.id);

        if (error) throw error;

        res.status(200).json({
            success: true,
            count: data.length,
            data
        });
    } catch (error) {
        console.error('Error fetching active batches:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export const updateWeight = async (req, res) => {
    try {
        const { id } = req.params;
        const { current_weight } = req.body;

        const { data, error } = await supabase
            .from('pig_batches')
            .update({ current_weight })
            .eq('id', id)
            .eq('owner_id', req.user.id)
            .select();

        if (error) throw error;

        res.status(200).json({
            success: true,
            message: 'Weight updated successfully',
            data
        });
    } catch (error) {
        console.error('Error updating weight:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export const getBatchSummary = async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('pig_batches')
            .select('pig_count,status')
            .eq('owner_id', req.user.id);

        if (error) throw error;

        const totalBatches = data.length;
        const totalPigs = data.reduce(
            (sum, batch) => sum + Number(batch.pig_count),
            0
        );

        const activeBatches = data.filter(
            batch => batch.status === 'Active'
        ).length;

        res.status(200).json({
            success: true,
            summary: {
                totalBatches,
                totalPigs,
                activeBatches
            }
        });
    } catch (error) {
        console.error('Error fetching summary:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

// ===== INDIVIDUAL PIG MANAGEMENT =====

export const getPigsByBatch = async (req, res) => {
    try {
        const { batchId } = req.params;
        const [batchResult, pigsResult] = await Promise.all([
            supabase
                .from('pig_batches')
                .select('id,batch_code,sale_price_per_kg,current_weight,start_weight,pig_count')
                .eq('id', batchId)
                .eq('owner_id', req.user.id)
                .single(),
            supabase
                .from('pigs')
                .select('id,batch_id,pig_identifier,pig_number,weight,health_status,notes,created_at,updated_at')
                .eq('batch_id', batchId)
                .eq('owner_id', req.user.id)
                .order('created_at', { ascending: true }),
        ]);

        const { data: batch, error: batchError } = batchResult;
        const { data: pigs, error: pigsError } = pigsResult;

        if (batchError || !batch) {
            console.error('Batch fetch error:', batchError);
            return res.status(404).json({
                success: false,
                message: 'Batch not found',
            });
        }

        if (pigsError) {
            if (pigsError.message?.includes("'owner_id' column")) {
                return res.status(500).json({
                    success: false,
                    message: 'Database migration required: run backend/config/migrations/20261009_owner_columns.sql in Supabase.',
                });
            }
            if ((pigsError.code === '42703' || pigsError.code === 'PGRST204')
                && /pig_identifier|pig_number/i.test(String(pigsError.message || ''))) {
                return res.status(503).json({
                    success: false,
                    message: 'Database migration required: run backend/config/migrations/20261201_standard_pig_identifiers.sql in Supabase SQL Editor.',
                });
            }
            throw pigsError;
        }

        const pigRows = pigs || [];
        let weightHistory = [];
        let historyAvailable = true;
        if (pigRows.length > 0) {
            try {
                const pigIds = pigRows.map((pig) => pig.id);
                weightHistory = await collectPages(() => supabase
                    .from('pig_weight_history')
                    .select('id,pig_id,weigh_in_date,age_days,recorded_weight,is_baseline,baseline_source,record_source,created_at')
                    .eq('owner_id', req.user.id)
                    .in('pig_id', pigIds)
                    .order('weigh_in_date', { ascending: false })
                    .order('created_at', { ascending: false }));
            } catch (historyError) {
                if (historyError.code === 'PGRST205' || historyError.code === '42P01'
                    || historyError.code === 'PGRST204' || historyError.code === '42703') {
                    historyAvailable = false;
                    console.warn('[pig-history] table or provenance column unavailable; apply the pig weight-history migrations.');
                } else {
                    throw historyError;
                }
            }
        }

        res.status(200).json({
            success: true,
            batch,
            data: attachWeightHistoryToPigs(pigRows, weightHistory, historyAvailable),
        });
    } catch (error) {
        console.error('Error fetching pigs:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

export const createPig = async (req, res) => {
    try {
        const { batch_id, weight, health_status, notes } = req.body;
        if (!batch_id || weight === undefined) {
            return res.status(400).json({
                success: false,
                message: 'Batch ID and weight are required',
            });
        }

        const result = await mutatePig(req.user.id, 'create', null, { batch_id, weight, health_status, notes });
        res.status(201).json({
            success: true,
            data: result.pig,
            batch: result.batch,
        });
    } catch (error) {
        console.error('Error creating pig:', error);
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.message,
        });
    }
};

export const updatePig = async (req, res) => {
    try {
        const { id } = req.params;
        const { weight, health_status, notes } = req.body;
        const pigUpdates = { weight, notes };
        if (Object.hasOwn(req.body, 'health_status')) pigUpdates.health_status = health_status;
        const result = await mutatePig(req.user.id, 'update', id, pigUpdates);
        res.status(200).json({
            success: true,
            data: result.pig,
            batch: result.batch,
        });
    } catch (error) {
        console.error('Error updating pig:', error);
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.message,
        });
    }
};

export const deletePig = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await mutatePig(req.user.id, 'delete', id, null);
        res.status(200).json({
            success: true,
            message: 'Pig deleted successfully',
            batch: result.batch,
        });
    } catch (error) {
        console.error('Error deleting pig:', error);
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.message,
        });
    }
};