import assert from 'node:assert/strict';
import test from 'node:test';
import { recordInventoryPurchase } from '../services/inventoryPurchaseService.js';

const key = '550e8400-e29b-41d4-a716-446655440000';

const makeStorage = (response) => ({
  calls: [],
  async rpc(name, args) {
    this.calls.push({ name, args });
    return response;
  },
});

test('records feed purchase with authenticated owner and actual purchase details', async () => {
  const storage = makeStorage({ data: { purchase: { id: 'purchase-1' }, duplicate: false }, error: null });
  const result = await recordInventoryPurchase(storage, 'owner-1', {
    purchaseType: 'feed', itemName: 'Tmpbc5', quantity: 50, totalAmount: 4140,
    purchaseDate: '2026-11-15', notes: 'receipt 12', idempotencyKey: key,
  }, { today: '2026-12-01' });

  assert.equal(result.purchase.id, 'purchase-1');
  assert.deepEqual(storage.calls, [{
    name: 'record_inventory_purchase',
    args: {
      p_owner_id: 'owner-1', p_purchase_type: 'feed', p_item_name: 'Tmpbc5',
      p_quantity: 50, p_total_amount: 4140, p_purchase_date: '2026-11-15',
      p_expiry_date: null, p_notes: 'receipt 12', p_idempotency_key: key,
    },
  }]);
});

test('requires vaccine purchase date and expiry before calling the atomic RPC', async () => {
  const storage = makeStorage({ data: { purchase: { id: 'purchase-2' }, duplicate: false }, error: null });
  const result = await recordInventoryPurchase(storage, 'owner-1', {
    purchaseType: 'vaccine', itemName: 'Vaccine A', quantity: 50, totalAmount: 1000,
    purchaseDate: '2026-11-15', expiryDate: '2027-03-01', idempotencyKey: key,
  }, { today: '2026-12-01' });
  assert.equal(result.purchase.id, 'purchase-2');
  assert.equal(storage.calls[0].args.p_purchase_date, '2026-11-15');
  assert.equal(storage.calls[0].args.p_expiry_date, '2027-03-01');
});

test('rejects invalid dates, quantities, prices, and idempotency keys before database access', async () => {
  const storage = makeStorage({ data: null, error: null });
  await assert.rejects(recordInventoryPurchase(storage, 'owner-1', {
    purchaseType: 'feed', itemName: 'Tmpbc5', quantity: 0, totalAmount: -1,
    purchaseDate: '2026-13-40', idempotencyKey: 'not-a-uuid',
  }, { today: '2026-12-01' }), { status: 400 });
  assert.equal(storage.calls.length, 0);
});

test('propagates RPC failures without reporting a successful purchase', async () => {
  const storage = makeStorage({ data: null, error: new Error('transaction rolled back') });
  await assert.rejects(recordInventoryPurchase(storage, 'owner-1', {
    purchaseType: 'feed', itemName: 'Tmpbc5', quantity: 50, totalAmount: 4140,
    purchaseDate: '2026-11-15', idempotencyKey: key,
  }, { today: '2026-12-01' }), /transaction rolled back/);
});
