// Refunds from RP Shop's order screen (filter rpshop_gateway_refund). RP Shop holds the lock, checks the amount
// left and records the refund; this file asks Stripe and answers {handled, gateway, ok, message, refund_id, unknown}.
// Old WooCommerce orders refund through their stored charge or intent; an order of the other mode (a live order while
// test mode is on) is refunded with that mode's key when Stripe says the payment isn't in the current mode.
const api = require('./stripe-api.js');
const money = require('./money.js');
const orders = require('./orders.js');
const intents = require('./intents.js');

const REFUND_RE = /^(re|pyr)_[A-Za-z0-9]{6,80}$/;

async function target(rp, data) {
  const tx = String(data.transaction_id || '');
  if (intents.CH_RE.test(tx)) return { charge: tx };
  if (intents.PI_RE.test(tx)) return { payment_intent: tx };
  const pi = String((await rp.getPostMeta(Number(data.order_id), '_stripe_intent_id')) || '');
  return intents.PI_RE.test(pi) ? { payment_intent: pi } : null;
}

async function refund(rp, gatewayId, data) {
  const out = (o) => Object.assign({ handled: true, gateway: gatewayId, ok: false, message: '' }, o);
  const t = await target(rp, data);
  if (!t) return out({ message: 'This order has no Stripe payment to refund. Refund it in your Stripe dashboard and record it as a manual refund.' });
  const currency = String(data.currency || '').toLowerCase();
  const amount = money.toStripe(data.amount, currency);
  if (!Number.isInteger(amount) || amount <= 0) return out({ message: 'The refund amount is not valid.' });
  const params = Object.assign({}, t, { amount, metadata: { order_id: String(Number(data.order_id)), reason: String(data.reason || '').slice(0, 500), rpshop_origin: 'rp-shop' } });
  // One key per click: RP Shop blocks a second gateway refund of the order while one is unclear.
  const idem = 'rpshop-stripe-refund-' + Number(data.order_id) + '-' + rp.randomToken(16).replace(/[^A-Za-z0-9]/g, '');
  let r = await api.request(rp, 'POST', 'refunds', params, { idempotencyKey: idem });
  if (!r.ok && (r.status === 404 || r.error.code === 'resource_missing')) {
    const c = await require('./settings.js').load(rp);
    const other = c.mode === 'test' ? 'live' : 'test';
    if (c.secrets[other]) r = await api.request(rp, 'POST', 'refunds', params, { idempotencyKey: idem + '-' + other, mode: other });
  }
  if (!r.ok) {
    if (api.unknown(r)) return out({ unknown: true, message: 'Stripe did not answer. Check the payment in your Stripe dashboard before trying again.' });
    return out({ message: r.error.message || 'Stripe refused the refund.' });
  }
  const re = r.data;
  if (!REFUND_RE.test(String(re.id || ''))) return out({ unknown: true, message: 'Stripe answered without a refund ID. Check your Stripe dashboard.' });
  if (re.status === 'failed' || re.status === 'canceled') return out({ message: 'Stripe could not refund: ' + String(re.failure_reason || re.status) });
  await orders.writeMeta(rp, Number(data.order_id), { _stripe_refund_id: re.id });
  return out({ ok: true, refund_id: re.id, message: re.status === 'pending' ? 'Stripe refund ' + re.id + ' is pending.' : 'Stripe refund ID: ' + re.id });
}

function register(rp) {
  rp.addFilter('rpshop_gateway_refund', async (res, gatewayId, data) => {
    if (!orders.GATEWAYS.includes(gatewayId)) return res;
    if ((rp.context() || {}).fired_by !== 'rp-shop' || !(await rp.currentUserCan('edit_shop_orders'))) return res;
    if (!data || typeof data !== 'object') return res;
    return refund(rp, gatewayId, data);
  }, 10, 3);
}

module.exports = { register };
