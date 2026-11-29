import * as expenseController from '../controllers/expensesController.js';
import express from 'express';
import { authMiddleware } from '../middlewares/authMiddleware.js';
import { validateBody, validateBatchOwnership } from '../middlewares/validate.js';
import expenseAiAnalysisHandler from '../controllers/expenseAiController.js';
import { rateLimit } from '../middlewares/rateLimit.js';

const expensesRouter = express.Router();
expensesRouter.use(authMiddleware);

expensesRouter.post('/create', validateBody({ required: ['expense_type', 'amount', 'expense_date'], nonNegative: ['amount'] }), expenseController.createExpense);

expensesRouter.get('/all', expenseController.getAllExpenses);

expensesRouter.get('/summary', expenseController.getExpenseSummary);

expensesRouter.post('/ai-analysis', rateLimit({ limit: 5, windowMs: 600000, key: (req) => req.user.id }), validateBody({}), validateBatchOwnership, expenseAiAnalysisHandler);

expensesRouter.get('/:id', expenseController.getExpenseById);

expensesRouter.put('/:id', validateBody({ update: true, nonNegative: ['amount'] }), validateBatchOwnership, expenseController.updateExpense);

expensesRouter.delete('/:id', expenseController.deleteExpense);

export default expensesRouter;
