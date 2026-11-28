
import {
    buildFinancialSnapshotRecord,
    calculateFinancialSummary,
    financialSummaryFromSnapshot,
    saveFinancialSnapshot,
} from '../services/financialSummaryService.js';

const validDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const readAll = async (makeQuery) => {
    const rows = [];
    for (let offset = 0; ; offset += 500) {
        const { data, error } = await makeQuery().range(offset, offset + 499);
        if (error) throw error;
        rows.push(...data);
        if (data.length < 500) return rows;
    }
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const parsePrice = (value) => {
    if (value === undefined || value === null || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 && parsed <= 100000 ? Number(parsed.toFixed(2)) : Number.NaN;
};

export const createFinancialReportHandler = (storageOverride = null) => async (req, res) => {
    const { from = '1900-01-01', to = '2999-12-31', batch_id: batchId } = req.query;
    const selectedPricePerKg = parsePrice(req.query.selected_price_per_kg);
    const referencePricePerKg = parsePrice(req.query.reference_price_per_kg);
    const priceSource = typeof req.query.price_source === 'string' ? req.query.price_source.trim().slice(0, 100) || null : null;
    if (!validDate(from) || !validDate(to) || from > to
        || batchId && !uuid.test(batchId)
        || Number.isNaN(selectedPricePerKg) || Number.isNaN(referencePricePerKg)) {
        return res.status(400).json({ success: false, message: 'Invalid date range, batch ID, or price assumption' });
    }

    try {
        const storage = storageOverride || (await import('../config/supabase.js')).default;
        const query = (table, fields, date) => {
            let q = storage.from(table).select(fields).eq('owner_id', req.user.id).order(date).order('id');
            q = q.gte(date, from).lte(date, to);
            if (batchId) q = q.eq('batch_id', batchId);
            return q;
        };
        const salesQuery = () => query('harvest_sales', 'id,sale_date,revenue,batch_id', 'sale_date');
        const expensesQuery = () => query('expenses', 'id,expense_date,amount,batch_id,expense_type,description', 'expense_date');
        const feedsQuery = () => query('feed_records', 'id,batch_id,quantity_kg,feeding_date,unit_price_at_usage', 'feeding_date');
        const vaccinationsQuery = () => query('vaccination_records', 'id,batch_id,dosage,vaccination_date,price_per_dose_at_usage', 'vaccination_date');
        const batchesQuery = () => {
            let q = storage.from('pig_batches')
                .select('id,pig_count,status,sale_price_per_kg')
                .eq('owner_id', req.user.id)
                .order('id');
            if (batchId) q = q.eq('id', batchId);
            return q;
        };

        const [salesResult, expensesResult, feedsResult, vaccinationsResult, batchesResult] = await Promise.allSettled([
            readAll(salesQuery),
            readAll(expensesQuery),
            readAll(feedsQuery),
            readAll(vaccinationsQuery),
            readAll(batchesQuery),
        ]);
        for (const result of [expensesResult, feedsResult, vaccinationsResult, batchesResult]) {
            if (result.status === 'rejected') throw result.reason;
        }
        const salesAvailable = salesResult.status === 'fulfilled';
        const salesError = salesAvailable ? null : String(salesResult.reason?.message || 'harvest_sales query failed');
        const sales = salesAvailable ? salesResult.value : [];
        const expenses = expensesResult.value;
        const feeds = feedsResult.value;
        const vaccinations = vaccinationsResult.value;
        const batches = batchesResult.value;
        if (batchId && !batches.some((batch) => String(batch.id) === String(batchId))) {
            return res.status(404).json({ success: false, message: 'Batch not found' });
        }
        const activeBatchIds = batches
            .filter((batch) => String(batch.status || '').trim().toLowerCase() === 'active')
            .map((batch) => batch.id);
        const pigs = activeBatchIds.length
            ? await readAll(() => storage.from('pigs')
                .select('batch_id,weight')
                .eq('owner_id', req.user.id)
                .in('batch_id', activeBatchIds)
                .order('id'))
            : [];

        const summary = calculateFinancialSummary({
            sales,
            salesAvailable,
            expenses,
            feedRecords: feeds,
            vaccinationRecords: vaccinations,
            batches,
            pigs,
            selectedPricePerKg,
            referencePricePerKg,
            priceSource,
        });
        const snapshotRecord = buildFinancialSnapshotRecord({
            ownerId: req.user.id,
            from,
            to,
            batchId: batchId || null,
            selectedPricePerKg,
            referencePricePerKg,
            priceSource,
            summary,
        });
        const snapshot = await saveFinancialSnapshot(storage, snapshotRecord);

        const months = new Map();
        const month = (date) => {
            const key = date.slice(0, 7);
            if (!months.has(key)) months.set(key, { month: key, revenue: 0, expenses: 0, profit: 0 });
            return months.get(key);
        };
        for (const row of sales) month(row.sale_date).revenue += Number(row.revenue);
        const expenseBreakdown = new Map();
        for (const row of expenses) {
            const amount = Number(row.amount);
            month(row.expense_date).expenses += amount;
            const expenseType = String(row.expense_type || '').trim() || 'Other';
            expenseBreakdown.set(expenseType, (expenseBreakdown.get(expenseType) || 0) + amount);
        }
        const round = (value) => Math.round(value * 100) / 100;
        res.json({ success: true, data: {
            from, to,
            actualRevenue: summary.actualRevenue,
            recordedExpenses: summary.recordedExpenses,
            recordedProfit: summary.recordedProfit,
            financialSummary: financialSummaryFromSnapshot(snapshot),
            expenseCount: expenses.length,
            expenseRecords: expenses.map((row) => ({
                id: row.id,
                batch_id: row.batch_id,
                expense_type: row.expense_type,
                amount: Number(row.amount),
                expense_date: row.expense_date,
                description: row.description || '',
            })),
            expenseBreakdown: [...expenseBreakdown.entries()]
                .map(([expense_type, amount]) => ({ expense_type, amount: round(amount) }))
                .sort((left, right) => left.expense_type.localeCompare(right.expense_type)),
            saleCount: salesAvailable ? sales.length : null,
            salesAvailable,
            salesError,
            basis: salesAvailable
                ? 'Recorded sales minus recorded expenses by transaction date. Excludes unrecorded costs; not full accounting profit.'
                : 'Recorded expenses loaded. Recorded sales are unavailable until the harvest_sales migration/table is available.',
            monthly: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)).map((row) => ({ ...row, revenue: round(row.revenue), expenses: round(row.expenses), profit: salesAvailable ? round(row.revenue - row.expenses) : null })),
        } });
    } catch (error) {
        const missingSnapshotTable = /financial_report_snapshots.*(does not exist|schema cache|could not find)/i
            .test(String(error?.message || ''));
        console.error('Financial report failed', {
            code: error?.code || null,
            name: error?.name || 'Error',
        });
        return res.status(missingSnapshotTable ? 503 : 500).json({
            success: false,
            message: missingSnapshotTable
                ? 'Financial summary storage is not configured. Run backend/config/migrations/20261129_financial_report_snapshots.sql in Supabase SQL Editor.'
                : 'Financial report could not be generated. Please try again.',
        });
    }
};

export const getFinancialReport = createFinancialReportHandler();
