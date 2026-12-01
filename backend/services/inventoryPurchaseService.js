const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validDate = (value) => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const isMoney = (value) => (typeof value === 'number' || typeof value === 'string' && value.trim() !== '')
  && Number.isFinite(Number(value))
  && Number(value) >= 0
  && Number(value) <= 999999999999.99
  && Math.abs(Number(value) * 100 - Math.round(Number(value) * 100)) <= 1e-7;
const error = (message, status = 400) => Object.assign(new Error(message), { status });

export const prepareInventoryPurchase = (purchase, { today } = {}) => {
  if (!purchase || typeof purchase !== 'object') throw error('Purchase details are required');
  const purchaseType = purchase.purchaseType;
  const itemName = typeof purchase.itemName === 'string' ? purchase.itemName.trim() : '';
  const quantity = Number(purchase.quantity);
  const totalAmount = Number(purchase.totalAmount);
  const purchaseDate = purchase.purchaseDate;
  const expiryDate = purchase.expiryDate || null;
  const notes = typeof purchase.notes === 'string' ? purchase.notes.trim() || null : null;
  const idempotencyKey = purchase.idempotencyKey;
  const currentDate = today || new Intl.DateTimeFormat('en-CA', {
    timeZone: process.env.APP_TIMEZONE || 'Asia/Manila',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());

  if (!['feed', 'vaccine'].includes(purchaseType)) throw error('Purchase type must be feed or vaccine');
  if (!itemName || itemName.length > 100) throw error('Item name is required and must be 100 characters or fewer');
  if (!Number.isFinite(quantity) || quantity <= 0) throw error('Purchased quantity must be greater than zero');
  if (!isMoney(purchase.totalAmount)) throw error('Total purchase amount must be a non-negative amount with no more than two decimal places');
  if (!validDate(purchaseDate) || purchaseDate > currentDate) throw error('Purchase date must be a valid actual date that is not in the future');
  if (!uuidPattern.test(String(idempotencyKey || ''))) throw error('A valid idempotency key is required');
  if (notes !== null && notes.length > 5000) throw error('Notes must be 5000 characters or fewer');
  if (purchaseType === 'feed' && (quantity > 1000000 || Math.abs(quantity * 1000 - Math.round(quantity * 1000)) > 1e-7 || expiryDate !== null)) {
    throw error('Feed quantity must be positive, support at most three decimals, and have no expiry date');
  }
  if (purchaseType === 'vaccine') {
    if (!Number.isSafeInteger(quantity) || quantity > 10000) throw error('Vaccine doses must be a whole number from 1 to 10,000');
    if (!validDate(expiryDate) || expiryDate < purchaseDate || expiryDate < currentDate) throw error('Vaccine expiry must be a valid date on or after the purchase date and today');
  }

  return {
    purchaseType,
    itemName,
    quantity,
    totalAmount: Number(totalAmount.toFixed(2)),
    purchaseDate,
    expiryDate,
    notes,
    idempotencyKey,
  };
};

export const recordInventoryPurchase = async (storage, ownerId, purchaseInput, options = {}) => {
  if (!ownerId) throw error('Authenticated farm owner is required', 401);
  if (!storage || typeof storage.rpc !== 'function') throw new TypeError('Inventory purchase storage is required');
  const purchase = prepareInventoryPurchase(purchaseInput, options);
  const { data, error: rpcError } = await storage.rpc('record_inventory_purchase', {
    p_owner_id: ownerId,
    p_purchase_type: purchase.purchaseType,
    p_item_name: purchase.itemName,
    p_quantity: purchase.quantity,
    p_total_amount: purchase.totalAmount,
    p_purchase_date: purchase.purchaseDate,
    p_expiry_date: purchase.expiryDate,
    p_notes: purchase.notes,
    p_idempotency_key: purchase.idempotencyKey,
  });
  if (rpcError) throw rpcError;
  if (!data?.purchase) throw new Error('Inventory purchase was not returned after the transaction');
  return data;
};
