import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const migrationPath = fileURLToPath(new URL('../config/migrations/20261030_create_pig_market_prices.sql', import.meta.url));

test('pig market observation key uses an immutable date expression', async () => {
  const sql = await readFile(path.resolve(migrationPath), 'utf8');
  const generatedExpression = sql.match(/observation_key\s+text\s+GENERATED ALWAYS AS \(([\s\S]*?)\) STORED/i)?.[1];

  assert.ok(generatedExpression, 'the market-price table defines its generated observation key');
  assert.match(generatedExpression, /observed_date\s*-\s*DATE\s*'2000-01-01'/i);
  assert.doesNotMatch(generatedExpression, /observed_date\s*::\s*text/i);
});
