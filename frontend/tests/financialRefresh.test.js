import assert from 'node:assert/strict';
import test from 'node:test';
import {
  notifyFinancialDataChanged,
  requestFinancialReport,
  subscribeToFinancialDataChanges,
} from '../src/utils/financialRefresh.js';

test('notifies the report when a purchase or synced record changes financial data', () => {
  const target = new EventTarget();
  let refreshCount = 0;
  const unsubscribe = subscribeToFinancialDataChanges(() => { refreshCount += 1; }, target);

  notifyFinancialDataChanged(target);
  notifyFinancialDataChanged(target);
  assert.equal(refreshCount, 2);

  unsubscribe();
  notifyFinancialDataChanged(target);
  assert.equal(refreshCount, 2);
});

test('ignores response-originated refresh events and accepts mutation notifications', () => {
  const target = new EventTarget();
  let refreshCount = 0;
  const unsubscribe = subscribeToFinancialDataChanges(() => { refreshCount += 1; }, target);

  target.dispatchEvent(new CustomEvent('prepapig:financial-data-changed', {
    detail: { source: 'financial-summary-response' },
  }));
  assert.equal(refreshCount, 0);

  notifyFinancialDataChanged(target);
  assert.equal(refreshCount, 1);
  unsubscribe();
});

test('deduplicates concurrent financial requests for the same reporting scope', async () => {
  let fetchCount = 0;
  let resolveFetch;
  const fetchImpl = () => {
    fetchCount += 1;
    return new Promise((resolve) => { resolveFetch = resolve; });
  };
  const request = (signal) => requestFinancialReport({
    scopeKey: 'owner-1|from=2026-11-01|to=2026-11-30|batch=all',
    url: '/reports/financial?from=2026-11-01&to=2026-11-30',
    headers: {},
    signal,
    fetchImpl,
  });
  const first = request(new AbortController().signal);
  const second = request(new AbortController().signal);

  assert.equal(fetchCount, 1);
  resolveFetch({ ok: true, json: async () => ({ success: true, data: { financialSummary: { recordedExpenses: 42 } } }) });
  const [firstData, secondData] = await Promise.all([first, second]);
  assert.deepEqual(firstData, secondData);
  assert.equal(firstData.financialSummary.recordedExpenses, 42);
});

test('cancels the underlying request only after the last same-scope consumer leaves', async () => {
  let fetchCount = 0;
  let fetchSignal;
  let resolveFetch;
  const fetchImpl = (_url, options) => {
    fetchCount += 1;
    fetchSignal = options.signal;
    return new Promise((resolve) => { resolveFetch = resolve; });
  };
  const makeRequest = (signal) => requestFinancialReport({
    scopeKey: 'owner-1|same-scope', url: '/reports/financial?scope=same', headers: {}, signal, fetchImpl,
  });
  const firstController = new AbortController();
  const secondController = new AbortController();
  const first = makeRequest(firstController.signal);
  const second = makeRequest(secondController.signal);

  firstController.abort();
  await assert.rejects(first, (error) => error.name === 'AbortError');
  assert.equal(fetchSignal.aborted, false);

  secondController.abort();
  await assert.rejects(second, (error) => error.name === 'AbortError');
  assert.equal(fetchSignal.aborted, true);
  assert.equal(fetchCount, 1);

  resolveFetch({ ok: true, json: async () => ({ success: true, data: {} }) });
});

test('a cancelled same-scope request can be retried and failed requests release the scope', async () => {
  let fetchCount = 0;
  const fetchImpl = async (_url, { signal }) => {
    fetchCount += 1;
    if (fetchCount === 1) {
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
    if (fetchCount === 2) return { ok: false, json: async () => ({ message: 'unavailable' }) };
    return { ok: true, json: async () => ({ success: true, data: { ready: true } }) };
  };
  const makeRequest = (signal) => requestFinancialReport({
    scopeKey: 'owner-1|retry-scope', url: '/reports/financial?scope=retry', headers: {}, signal, fetchImpl,
  });
  const controller = new AbortController();
  const cancelled = makeRequest(controller.signal);
  controller.abort();
  await assert.rejects(cancelled, (error) => error.name === 'AbortError');
  await assert.rejects(makeRequest(new AbortController().signal), /unavailable/i);
  assert.deepEqual(await makeRequest(new AbortController().signal), { ready: true });
  assert.equal(fetchCount, 3);
});
