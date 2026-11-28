import assert from 'node:assert/strict';
import test from 'node:test';
import { getAiErrorMessage } from '../src/utils/aiErrorMessages.js';

test('distinguishes the app safety budget from a Google daily quota rejection', () => {
  assert.match(getAiErrorMessage('app_quota_daily'), /PrepAPig.*own.*rolling 24-hour/i);
  assert.match(getAiErrorMessage('quota_daily'), /Google.*Gemini.*daily request limit/i);
  assert.notEqual(getAiErrorMessage('app_quota_daily'), getAiErrorMessage('quota_daily'));
});

test('distinguishes the app request-rate cap from a Google provider rate limit', () => {
  assert.match(getAiErrorMessage('app_quota_rpm'), /PrepAPig.*own.*per-minute/i);
  assert.match(getAiErrorMessage('quota_rpm'), /Google.*Gemini.*rate limit/i);
});
