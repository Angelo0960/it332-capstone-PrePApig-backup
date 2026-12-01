import { reportAiRequestGuard } from '../middlewares/aiRequestGuard.js';
import { getFinancialReport } from '../controllers/financialController.js';
import * as reportController from '../controllers/reportController.js';
import { generateAiProfitAnalysis } from '../controllers/profitAnalysisController.js';
import { getBatchGrowthHistory } from '../controllers/batchGrowthController.js';
import express from 'express';
import { authMiddleware } from '../middlewares/authMiddleware.js';

const reportRouter = express.Router();
reportRouter.use(authMiddleware);

reportRouter.get('/financial', getFinancialReport);
reportRouter.post('/ai-profit-analysis', reportAiRequestGuard, generateAiProfitAnalysis);

reportRouter.get('/dashboard', reportController.getDashboardReport);

reportRouter.get('/feeds', reportController.getFeedReport);

reportRouter.get('/expenses', reportController.getExpenseReport);
reportRouter.get('/sold-batches', reportController.getSoldBatchesReport);
reportRouter.get('/batch-weight-summary', reportController.getBatchWeightSummary);
reportRouter.get('/batch-growth-history', getBatchGrowthHistory);
reportRouter.get('/analytics', reportController.getAnalyticsData);
reportRouter.get('/analytics.proto', reportController.getAnalyticsDataProto);

reportRouter.get('/analytics/summary', reportController.getAnalyticsSummary);
reportRouter.get('/analytics/timeseries', reportController.getAnalyticsSummary);
reportRouter.get('/export', reportController.exportReport);

export default reportRouter;