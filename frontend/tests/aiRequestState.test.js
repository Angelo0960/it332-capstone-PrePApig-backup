import assert from 'node:assert/strict';
import test from 'node:test';

let isCurrentAiRequest;
try {
  ({ isCurrentAiRequest } = await import('../src/utils/aiRequestState.js'));
} catch {
  // Keep the pre-implementation RED signal as an assertion, not an import crash.
}

test('recognizes only a non-aborted request that still owns the active slot', () => {
  assert.equal(typeof isCurrentAiRequest, 'function');
  const current = new AbortController();
  const previous = new AbortController();

  assert.equal(isCurrentAiRequest(current, current), true);
  assert.equal(isCurrentAiRequest(previous, current), false);
  previous.abort();
  assert.equal(isCurrentAiRequest(previous, previous), false);
});
