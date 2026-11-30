import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const migrationDir = fileURLToPath(new URL('../config/migrations/', import.meta.url));
const feedFunctionPattern = /CREATE OR REPLACE FUNCTION public\.create_feed_record_with_weight_gain\([\s\S]*?\n\$\$;/i;

const getLatestFeedFunction = async () => {
  const migrationFiles = (await readdir(migrationDir))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  let latestDefinition = null;

  for (const file of migrationFiles) {
    const sql = await readFile(path.join(migrationDir, file), 'utf8');
    const definition = sql.match(feedFunctionPattern)?.[0];
    if (definition) latestDefinition = { file, definition, sql };
  }

  return latestDefinition;
};

test('feed usage records each updated pig weight in history within the feed transaction', async () => {
  const latest = await getLatestFeedFunction();
  assert.ok(latest, 'a feed-usage RPC migration exists');

  assert.match(latest.sql, /ALTER TABLE public\.pig_weight_history[\s\S]*ADD COLUMN IF NOT EXISTS record_source text/i);
  assert.match(latest.definition, /WITH\s+updated_pigs\s+AS\s*\([\s\S]*?UPDATE public\.pigs[\s\S]*?RETURNING[\s\S]*?weight[\s\S]*?\)\s*INSERT INTO public\.pig_weight_history/i);
  assert.match(latest.definition, /pig_id,\s*owner_id,\s*weigh_in_date,\s*age_days,\s*recorded_weight,\s*record_source/i);
  assert.match(latest.definition, /GREATEST\(\s*0,\s*COALESCE\(batch\.age_on_acquisition,\s*0\)\s*\+\s*\(v_feeding_date\s*-\s*COALESCE\(batch\.date_acquired,\s*batch\.created_at::date\)\)\s*\)/i);
  assert.match(latest.definition, /updated\.weight,\s*'feed_calculated'/i);
  assert.match(latest.definition, /UPDATE public\.feed_stocks[\s\S]*UPDATE public\.pig_batches/i);
});
