// "Re-check payment with Stripe" on RP Shop's order screen (RP Shop 0.29.0 filters rpshop_gateway_order_actions and
// rpshop_gateway_order_action), as the old plugin's order action: the order's intent is read from Stripe now and its
// state reported to RP Shop, which ignores what it already knows. Offered for this gateway's orders that are pending,
// failed, or on hold waiting for Stripe, with a Stripe intent and no lost dispute. Staff only (edit_shop_orders);
// asked by RP Shop only (fired_by). A payment of the other mode (test while live) is never reported.
const settings = require('./settings.js');
const orders = require('./orders.js');
const intents = require('./intents.js');

const ID = 'stripe';
const ACTION = 'stripe_recheck';

const SAID = {
  paid: 'Stripe says the payment went through: the order is updated (see its notes).',
  authorized: 'Stripe says the payment is authorized: capture it from this screen.',
  pending: 'Stripe says the payment is still being processed or waits for the customer: the order stays on hold until it settles.',
  failed: 'Stripe says the payment failed or was cancelled: the order is marked failed and the customer can pay again.',
  action: 'Stripe is waiting for the customer to confirm the payment (for example 3D Secure). Nothing changed.',
  other: 'Stripe has no finished payment for this order yet. Nothing changed.',
};

function eligibleOrder(order) {
  if (!order || !orders.ours(order) || order.s('_rps_dispute_lost') || !intents.PI_RE.test(order.s('_stripe_intent_id'))) return false;
  return order.status === 'wc-pending' || order.status === 'wc-failed' || (order.status === 'wc-on-hold' && order.s('_rps_awaiting_gateway') === 'yes');
}

async function run(rp, orderId) {
  const c = await settings.load(rp);
  if (!c.ready) return { ok: false, message: 'Stripe is not set up (no keys for ' + c.mode + ' mode).' };
  const order = await orders.get(rp, orderId);
  if (!eligibleOrder(order)) return { ok: false, message: 'No check was run: the order is no longer waiting for Stripe, or it has no Stripe payment to look up. Check it in your Stripe dashboard.' };
  const id = order.s('_stripe_intent_id');
  const pi = await intents.retrieve(rp, id);
  if (!pi) {
    // Maybe made in the other mode (switched since): said, never reported (test money must not pay a live order).
    const other = await intents.retrieve(rp, id, c.mode === 'test' ? 'live' : 'test');
    if (other) return { ok: false, message: 'This payment (' + id + ') was made in ' + (other.livemode ? 'live' : 'test') + ' mode, and Stripe is now in ' + c.mode + ' mode. Nothing changed: check it in your Stripe dashboard.' };
    return { ok: false, message: 'Stripe could not be reached or does not know this payment (' + id + '). Try again later, or check it in your Stripe dashboard.' };
  }
  if (!!pi.livemode !== (c.mode === 'live')) return { ok: false, message: 'This payment was made in ' + (pi.livemode ? 'live' : 'test') + ' mode. Nothing changed.' };
  if (!(await intents.belongs(rp, pi, order))) return { ok: false, message: 'The Stripe payment saved on this order belongs to another order. Check it in your Stripe dashboard.' };
  const before = order.status;
  const outcome = await intents.report(rp, order, pi);
  await rp.log('order #' + order.id + ': payment re-checked with Stripe by staff (' + pi.status + ')', 'info');
  // Said from what really happened: RP Shop may have known it already, or queued it.
  const now = await orders.get(rp, order.id);
  if (now && now.status === before && ['paid', 'authorized', 'failed'].includes(outcome)) return { ok: true, message: 'Stripe says: ' + pi.status + '. The order did not change yet; if it stays like this, reload the page in a minute.' };
  return { ok: true, message: SAID[outcome] || SAID.other };
}

function register(rp) {
  rp.addFilter('rpshop_gateway_order_actions', async (list, data) => {
    if ((rp.context() || {}).fired_by !== 'rp-shop' || !data || data.gateway !== ID) return list;
    if (!eligibleOrder(await orders.get(rp, Number(data.order_id)))) return list;
    return [].concat(Array.isArray(list) ? list : [], {
      gateway: ID,
      id: ACTION,
      label: 'Re-check payment with Stripe',
      description: 'Reads this order\'s payment from Stripe now and updates the order if it was paid, failed or is still waiting. Use it when a webhook may have been missed.',
    });
  }, 10, 2);
  rp.addFilter('rpshop_gateway_order_action', async (res, gatewayId, actionId, orderId) => {
    if (gatewayId !== ID || actionId !== ACTION || (rp.context() || {}).fired_by !== 'rp-shop') return res;
    if (!(await rp.currentUserCan('edit_shop_orders'))) return { handled: true, ok: false, message: 'You are not allowed to change orders.' };
    // A burst of clicks can't flood Stripe: 10 checks a minute per order.
    const rl = await rp.rateLimit('rpshop-stripe-recheck:' + Number(orderId), 10, 60);
    if (rl && rl.allowed === false) return { handled: true, ok: false, message: 'Checked several times just now. Wait a minute and try again.' };
    try {
      return Object.assign({ handled: true }, await run(rp, Number(orderId)));
    } catch (e) {
      await rp.log('order #' + Number(orderId) + ': Stripe re-check failed: ' + String((e && e.message) || e).slice(0, 150), 'error');
      return { handled: true, ok: false, message: 'The check could not be finished. See Tools › Logs.' };
    }
  }, 10, 4);
}

module.exports = { register, ACTION };
