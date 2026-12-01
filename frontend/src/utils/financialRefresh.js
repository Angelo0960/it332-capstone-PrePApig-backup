const FINANCIAL_DATA_CHANGED_EVENT = 'prepapig:financial-data-changed';
const activeFinancialRequests = new Map();

const abortError = (signal) => (
  signal?.reason?.name === 'AbortError'
    ? signal.reason
    : new DOMException('Financial report request was cancelled.', 'AbortError')
);

export const notifyFinancialDataChanged = (target = globalThis.window) => {
  if (!target?.dispatchEvent) return false;
  target.dispatchEvent(new CustomEvent(FINANCIAL_DATA_CHANGED_EVENT, {
    detail: { source: 'financial-data-mutation' },
  }));
  return true;
};

export const subscribeToFinancialDataChanges = (onChange, target = globalThis.window) => {
  if (typeof onChange !== 'function') throw new TypeError('A financial data change callback is required');
  if (!target?.addEventListener || !target?.removeEventListener) return () => {};
  const handleChange = (event) => {
    if (event.detail?.source !== 'financial-data-mutation') return;
    onChange(event);
  };
  target.addEventListener(FINANCIAL_DATA_CHANGED_EVENT, handleChange);
  return () => target.removeEventListener(FINANCIAL_DATA_CHANGED_EVENT, handleChange);
};

export const requestFinancialReport = ({ scopeKey, url, headers, signal, fetchImpl = globalThis.fetch }) => {
  if (!scopeKey || !url || typeof fetchImpl !== 'function') {
    return Promise.reject(new TypeError('A financial report scope, URL, and fetch implementation are required'));
  }
  if (signal?.aborted) return Promise.reject(abortError(signal));

  let request = activeFinancialRequests.get(scopeKey);
  if (!request || request.controller.signal.aborted) {
    const controller = new AbortController();
    request = { controller, subscribers: new Set(), settled: false, promise: null };
    activeFinancialRequests.set(scopeKey, request);
    request.promise = (async () => {
      const response = await fetchImpl(url, { headers, signal: controller.signal, cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'Financial report unavailable');
      return result.data;
    })().finally(() => {
      request.settled = true;
      if (activeFinancialRequests.get(scopeKey) === request) activeFinancialRequests.delete(scopeKey);
    });
  }

  return new Promise((resolve, reject) => {
    const subscriber = {};
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal?.removeEventListener('abort', onAbort);
      request.subscribers.delete(subscriber);
      if (!request.settled && request.subscribers.size === 0) {
        request.controller.abort();
        if (activeFinancialRequests.get(scopeKey) === request) activeFinancialRequests.delete(scopeKey);
      }
    };
    const onAbort = () => {
      release();
      reject(abortError(signal));
    };

    request.subscribers.add(subscriber);
    signal?.addEventListener('abort', onAbort, { once: true });
    request.promise.then((data) => {
      if (released) return;
      release();
      resolve(data);
    }, (error) => {
      if (released) return;
      release();
      reject(error);
    });
  });
};
