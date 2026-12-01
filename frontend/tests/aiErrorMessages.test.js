import assert from 'node:assert/strict';
import test from 'node:test';
import { getAiErrorMessage } from '../src/utils/aiErrorMessages.js';

test('distinguishes the app safety budget from an AI provider daily quota rejection', () => {
  assert.match(getAiErrorMessage('app_quota_daily'), /PrepAPig.*own.*current Google project day/i);
  assert.match(getAiErrorMessage('quota_daily'), /AI provider.*daily request limit/i);
  assert.notEqual(getAiErrorMessage('app_quota_daily'), getAiErrorMessage('quota_daily'));
});

test('distinguishes the app request-rate cap from an AI provider rate limit', () => {
  assert.match(getAiErrorMessage('app_quota_rpm'), /PrepAPig.*own.*per-minute/i);
  assert.match(getAiErrorMessage('quota_rpm'), /AI provider.*rate limit/i);
  assert.match(getAiErrorMessage('app_quota_tpm'), /PrepAPig.*own.*per-minute.*input-token/i);
});

test('maps a truncated AI answer to a concise retry message', () => {
  assert.equal(getAiErrorMessage('truncated_response'), 'AI reply was cut short. Try again.');
});


test('maps permanent provider and response-validation failures to actionable safe messages', () => {
  assert.match(getAiErrorMessage('authentication'), /authentication failed/i);
  assert.match(getAiErrorMessage('billing'), /billing|credits/i);
  assert.match(getAiErrorMessage('permission'), /permission denied/i);
  assert.match(getAiErrorMessage('provider_not_found'), /preset|endpoint.*not found/i);
  assert.match(getAiErrorMessage('timeout'), /timed out/i);
  assert.match(getAiErrorMessage('schema_validation'), /required analysis fields/i);
  assert.match(getAiErrorMessage('fallback_unavailable'), /both configured providers/i);
});
