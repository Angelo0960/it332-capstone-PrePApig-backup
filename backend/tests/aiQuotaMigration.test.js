import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const migrationPath = fileURLToPath(new URL('../config/migrations/20261201_gemini_model_quota_limits.sql', import.meta.url));

test('Gemini quota migration rejects NULL reservation dimensions and preserves project-day/TPM checks', async () => {
  const sql = await readFile(migrationPath, 'utf8');
  const functionDefinition = sql.match(
    /CREATE OR REPLACE FUNCTION public\.reserve_gemini_api_request\([\s\S]*?\n\$\$;/i,
  )?.[0];

  assert.ok(functionDefinition, 'migration defines reserve_gemini_api_request');
  assert.match(functionDefinition, /p_model\s+IS\s+NULL/i);
  assert.match(functionDefinition, /p_feature\s+IS\s+NULL/i);
  assert.match(functionDefinition, /p_request_id\s+IS\s+NULL/i);
  assert.match(functionDefinition, /p_rpm_limit\s+IS\s+NULL/i);
  assert.match(functionDefinition, /p_daily_limit\s+IS\s+NULL/i);
  assert.match(functionDefinition, /p_input_tokens\s+IS\s+NULL/i);
  assert.match(functionDefinition, /America\/Los_Angeles/);
  assert.match(functionDefinition, /p_input_tokens\s*>\s*p_tpm_limit/i);
  assert.match(functionDefinition, /recent_tokens\s*\+\s*p_input_tokens\s*>\s*p_tpm_limit/i);
});
