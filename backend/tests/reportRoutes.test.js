import assert from 'node:assert/strict';
import test from 'node:test';

const payload = Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url');
const testSupabaseKey = `eyJhbGciOiJub25lIn0.${payload}.test`;
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = testSupabaseKey;
process.env.SUPABASE_ANON_KEY = testSupabaseKey;

const { reportAiRequestGuard } = await import('../middlewares/aiRequestGuard.js');
const { default: reportRouter } = await import('../routes/reportRoutes.js');
const { default: feedRouter } = await import('../routes/feedRoutes.js');

test('profit-analysis route installs the shared AI request guard before its handler', () => {
  const layer = reportRouter.stack.find((item) => item.route?.path === '/ai-profit-analysis');
  assert.ok(layer, 'profit-analysis route is registered');
  const handlers = layer.route.stack.map((entry) => entry.handle);
  assert.equal(handlers[0], reportAiRequestGuard);
  assert.equal(handlers.at(-1).name, 'generateAiProfitAnalysis');
  assert.equal(handlers.length, 2);
});

test('feed forecast AI route shares the request guard and preserves its existing limiter', () => {
  const layer = feedRouter.stack.find((item) => item.route?.path === '/forecast/ai-analysis');
  assert.ok(layer, 'feed forecast AI route is registered');
  const handlers = layer.route.stack.map((entry) => entry.handle);
  assert.equal(handlers[0], reportAiRequestGuard);
  assert.equal(handlers.length, 3);
});
