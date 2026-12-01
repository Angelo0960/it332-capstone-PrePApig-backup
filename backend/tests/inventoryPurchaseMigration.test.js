import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const migrationUrl = new URL('../config/migrations/20261201_inventory_purchases.sql', import.meta.url);
const migrationPath = fileURLToPath(migrationUrl);

test('inventory purchase migration enforces durable owner-scoped idempotent transactions', async () => {
  const sql = await readFile(migrationPath, 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.inventory_purchases/i);
  assert.match(sql, /UNIQUE\s*\(owner_id,\s*idempotency_key\)/i);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /owner_id\s*=\s*auth\.uid\(\)/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.record_inventory_purchase/i);
  assert.match(sql, /pg_advisory_xact_lock/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.record_inventory_purchase/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.record_inventory_purchase[^;]*TO service_role/i);
  assert.match(sql, /ON CONFLICT\s*\(owner_id,\s*feed_type\)[\s\S]*?stock_quantity\s*=\s*public\.feed_stocks\.stock_quantity\s*\+\s*EXCLUDED\.stock_quantity/i);
  assert.match(sql, /INSERT INTO public\.vaccine_stock_lots/i);
  assert.match(sql, /INSERT INTO public\.vaccine_stocks/i);
});

test('inventory purchase migration keeps acquisition out of consumption records', async () => {
  const sql = await readFile(migrationPath, 'utf8');
  assert.doesNotMatch(sql, /INSERT INTO public\.(feed_records|vaccination_records)/i);
  assert.match(sql, /purchase_date\s+date\s+NOT NULL/i);
  assert.match(sql, /total_amount\s+numeric\(14,2\)/i);
  assert.match(sql, /unit_price\s+numeric\(14,6\)/i);
});
