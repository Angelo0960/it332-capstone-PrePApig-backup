// In-memory only: a new browser document starts with an empty store.
let owner = null;
const results = new Map();
function syncOwner() {
  const token = globalThis.localStorage?.getItem('token');
  let next = null;
  try {
    const encoded = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
    next = payload.id || payload.sub || payload.email || null;
  } catch { /* no authenticated owner */ }
  if (next !== owner) { results.clear(); owner = next; }
  return owner;
}
export function clearReportAiMemory() { results.clear(); owner = null; }
export function readAnalysis(feature) { return syncOwner() ? results.get(feature) || null : null; }
export function retainAnalysis(feature, value) {
  if (syncOwner() && value) results.set(feature, value);
  return value || readAnalysis(feature);
}
export function analysisIsOlder(value, key) { return Boolean(value && value._cacheKey !== key); }
