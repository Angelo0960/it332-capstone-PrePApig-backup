import * as pigBatchController from '../controllers/pigController.js';
import express from 'express';
import { authMiddleware } from '../middlewares/authMiddleware.js';
import { validateBody } from '../middlewares/validate.js';

const pigBatchRouter = express.Router();
pigBatchRouter.use(authMiddleware);

// Batch CRUD
pigBatchRouter.post('/create', validateBody({ required: ['pig_count'], nonNegative: ['start_weight', 'current_weight', 'sale_price_per_kg'], integers: ['pig_count', 'age_on_acquisition'], nullable: ['sale_price_per_kg'] }), pigBatchController.createBatch);
pigBatchRouter.get('/all', pigBatchController.getAllBatches);
pigBatchRouter.get('/all', pigBatchController.getAllBatches);
pigBatchRouter.get('/next-id', pigBatchController.getNextBatchId);
pigBatchRouter.get('/financial-summary', pigBatchController.getBatchFinancialSummary);
pigBatchRouter.get('/active', pigBatchController.getActiveBatches);
pigBatchRouter.get('/summary', pigBatchController.getBatchSummary);

// Individual pig management – MUST COME BEFORE the generic :id
pigBatchRouter.get('/batch/:batchId/pigs', pigBatchController.getPigsByBatch);
pigBatchRouter.post('/pig', validateBody({ required: ['batch_id', 'weight'], nonNegative: ['weight'] }), pigBatchController.createPig);
pigBatchRouter.put('/pig/:id', validateBody({ update: true, forbidden: ['batch_id'], nonNegative: ['weight'] }), pigBatchController.updatePig);
pigBatchRouter.delete('/pig/:id', pigBatchController.deletePig);

// Batch by ID – MUST COME LAST
pigBatchRouter.get('/:id', pigBatchController.getBatchById);
pigBatchRouter.put('/:id', validateBody({ update: true, forbidden: ['batch_id'], nonNegative: ['start_weight', 'current_weight', 'sale_price_per_kg'], integers: ['pig_count', 'age_on_acquisition'], nullable: ['sale_price_per_kg'] }), pigBatchController.updateBatch);
pigBatchRouter.delete('/:id', pigBatchController.deleteBatch);
pigBatchRouter.patch('/:id/weight', validateBody({ required: ['current_weight'], nonNegative: ['current_weight'] }), pigBatchController.updateWeight);

export default pigBatchRouter;