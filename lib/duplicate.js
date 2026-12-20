// Duplicate payment prevention, as WooCommerce Stripe Gateway 11.x (class-wc-stripe-duplicate-payment-prevention):
// a shopper who paid, lost the answer and places the same order again is sent to the paid order instead of being
// charged twice. Keyed on the purchase, not the order (each resubmit is a new order): mode, RP Shop's cart hash (what
// was bought and the total), currency, email and account. Kept 2 minutes (cache paid-cart:<key>), cleared when the shopper sees the paid
// order's thank-you page (RP Shop action rpshop_order_received_viewed), so a deliberate repurchase goes through.
// Two submissions at the very same moment: the second waits while the first is charging (cache charging:<key>,
// best effort: the core has no lock; pay.js disables its button meanwhile).
const orders = require('./orders.js');

const GROUP = 'rpshop-stripe';
const WINDOW = 120;
const CHARGED = ['wc-processing', 'wc-completed', 'wc-phauthorized'];
const ip = (rp) => String((rp.request() || {}).ip || '');

// As WooCommerce: the cart hash (what was bought and the total; RP Shop 0.30.0 writes _cart_hash), the email and the
// account. Orders without a hash (placed before) get no guard.
async function keyOf(rp, mode, order) {
  const email = order.s('_billing_email').trim().toLowerCase();
  const cart = order.s('_cart_hash');
  if (!email || !/^[0-9a-f]{16,64}$/.test(cart)) return '';
  const parts = [mode, cart, order.s('_order_currency').toUpperCase(), email, String(Number(order.s('_customer_user')) || 0)];
  return String(await rp.hash('sha256', parts.join('|'))).slice(0, 40);
}

// Has Stripe got this shopper's money for the order (paid, held, or on hold with a payment)?
const charged = (o) => !!o && orders.ours(o) && (CHARGED.includes(o.status) || (o.status === 'wc-on-hold' && !!o.s('_transaction_id')));

// The earlier paid order of the same purchase by the same shopper, or null. Also null when the guard can't apply.
async function earlierPaid(rp, mode, order) {
  const key = await keyOf(rp, mode, order);
  if (!key) return null;
  let rec = null;
  try { rec = await rp.cache.get('paid-cart:' + key, GROUP); } catch (e) { rec = null; }
  if (!rec || typeof rec !== 'object' || Number(rec.order_id) === order.id || Date.now() / 1000 - Number(rec.at || 0) >= WINDOW) return null;
  const paid = await orders.get(rp, Number(rec.order_id));
  if (!charged(paid)) return null;
  // The same shopper: the same account, or for guests the same address the payment came from (no session here, so
  // guests only get a message, never the other order's page: pay-route.js).
  const uid = Number(order.s('_customer_user')) || 0;
  if (uid > 0 ? Number(paid.s('_customer_user')) !== uid : !rec.ip || rec.ip !== ip(rp)) return null;
  return paid;
}

// Is another order of the same purchase being charged right now? Marks this one as charging (2 minutes at most).
async function busyElsewhere(rp, mode, order) {
  const key = await keyOf(rp, mode, order);
  if (!key) return false;
  try {
    const other = await rp.cache.get('charging:' + key, GROUP);
    if (other && Number(other) !== order.id) return true;
    await rp.cache.set('charging:' + key, order.id, { group: GROUP, ttl: WINDOW });
  } catch (e) { /* no guard without the cache */ }
  return false;
}
async function doneCharging(rp, mode, order) {
  const key = await keyOf(rp, mode, order);
  if (!key) return;
  try {
    if (Number(await rp.cache.get('charging:' + key, GROUP)) === order.id) await rp.cache.delete('charging:' + key, GROUP);
  } catch (e) { /* expires in 2 minutes */ }
}

// The order was paid or held through this request: remembered for 2 minutes (the first record of an order wins).
async function remember(rp, mode, order) {
  const key = await keyOf(rp, mode, order);
  if (!key) return;
  try {
    const have = await rp.cache.get('paid-cart:' + key, GROUP);
    if (have && Number(have.order_id) === order.id) return;
    await rp.cache.set('paid-cart:' + key, { order_id: order.id, at: Math.floor(Date.now() / 1000), ip: ip(rp) }, { group: GROUP, ttl: WINDOW });
  } catch (e) { /* no guard without the cache */ }
}

async function forget(rp, mode, order) {
  const key = await keyOf(rp, mode, order);
  if (!key) return;
  try {
    const have = await rp.cache.get('paid-cart:' + key, GROUP);
    if (have && Number(have.order_id) === order.id) await rp.cache.delete('paid-cart:' + key, GROUP);
  } catch (e) { /* expires in 2 minutes */ }
}

function register(rp) {
  // The shopper reached the paid order's thank-you page (RP Shop 0.30.0, key checked): a later purchase of the same
  // items is a deliberate one.
  rp.addAction('rpshop_order_received_viewed', async (orderId) => {
    if ((rp.context() || {}).fired_by !== 'rp-shop') return;
    const order = await orders.get(rp, Number(orderId));
    if (!orders.ours(order)) return;
    const c = await require('./settings.js').load(rp);
    await forget(rp, c.mode, order);
  });
}

module.exports = { register, earlierPaid, busyElsewhere, doneCharging, remember };
