// Held card payments (capture setting off). New orders: RP Shop's "Payment authorized" box calls the capture filter
// (rpshop_gateway_capture); RP Shop holds the lock and decides what is allowed. Old WooCommerce orders (On hold,
// _stripe_charge_captured = no): captured when staff move them to Processing or Completed, released when cancelled,
// as WooCommerce Stripe Gateway did. Those provider calls run as queued jobs, never inside RP Shop's status save.
const api = require('./stripe-api.js');
const money = require('./money.js');
const orders = require('./orders.js');
const intents = require('./intents.js');

const SLUG = 'rpshop-stripe';
const CAPTURE_JOB = 'rpshop_stripe_capture';
const CANCEL_JOB = 'rpshop_stripe_cancel';

// RP Shop's capture box. a: {order_id, order_key, transaction_id, amount, auth_amount, total, currency, authorization_token}
async function capture(rp, gatewayId, a) {
  const out = (o) => Object.assign({ handled: true, ok: false, message: '' }, o);
  const piId = String(a.authorization_token || '');
  const order = await orders.get(rp, Number(a.order_id));
  if (!order || !intents.PI_RE.test(piId)) return out({ message: 'No Stripe authorization on this order.' });
  const pi = await intents.retrieve(rp, piId);
  if (!pi) return out({ unknown: true, message: 'Stripe did not answer. Check the payment in your Stripe dashboard.' });
  if (!(await intents.belongs(rp, pi, order))) return out({ message: 'This authorization belongs to another order.' });
  if (pi.status !== 'requires_capture') return out({ message: 'Stripe says this payment can no longer be captured (' + String(pi.status) + '). Authorizations expire after 7 days.' });
  const cur = String(pi.currency || '');
  const amount = money.toStripe(a.amount, cur);
  if (!Number.isInteger(amount) || amount <= 0 || amount > pi.amount_capturable) return out({ message: 'The amount to capture is not valid.' });
  const r = await api.request(rp, 'POST', 'payment_intents/' + piId + '/capture', { amount_to_capture: amount, expand: ['latest_charge.balance_transaction'] }, { idempotencyKey: 'rpshop-stripe-capture-' + piId + '-' + amount });
  if (!r.ok) {
    if (api.unknown(r)) return out({ unknown: true, message: 'Stripe did not answer. Check the payment in your Stripe dashboard before trying again.' });
    return out({ message: r.error.message || 'Stripe refused the capture.' });
  }
  const done = r.data;
  const captured = money.fromStripe(done.amount_received, cur);
  const total = String(a.total || '');
  await intents.recordMeta(rp, order, done, true);
  const tx = intents.chargeId(done) || done.id;
  const partial = Number(captured) < Number(total);
  try {
    await rp.doAction('rpshop_payment_complete', Object.assign(
      { gateway: gatewayId, order_id: order.id, order_key: order.s('_order_key'), transaction_id: tx, amount: total, currency: cur.toUpperCase(), message: 'Stripe charge captured (Charge ID: ' + tx + ')' },
      partial ? { captured_amount: captured, discount_label: 'Not captured', partial_capture: '1' } : {},
    ));
  } catch (e) {
    // The money is captured: say so, RP Shop's own retry and notices handle the record.
    await rp.log('order #' + order.id + ': captured in Stripe, report to RP Shop failed: ' + String((e && e.message) || e).slice(0, 150), 'error');
  }
  return out({ ok: true, message: 'Captured ' + captured + ' ' + cur.toUpperCase() + ' in Stripe.', captured_amount: captured });
}

// Held orders moved on by status (old WooCommerce ones, or new ones set to Processing/Completed instead of using the
// Capture box): a queued job re-reads the order and acts only on what it finds now.
async function heldJob(rp, kind, orderId) {
  const by = (rp.context() || {}).fired_by;
  if (by && by !== SLUG && by !== 'rp-shop') return;
  const order = await orders.get(rp, Number(orderId));
  if (!orders.ours(order) || order.s('_stripe_charge_captured') !== 'no') return;
  const piId = order.s('_stripe_intent_id');
  const pi = await intents.retrieve(rp, piId);
  if (!pi) throw new Error('order #' + order.id + ': Stripe did not answer');
  const link = rp.adminUrl('page?page=rp-shop-orders&order=' + order.id);
  if (!(await intents.belongs(rp, pi, order))) {
    await rp.notifyAdmins('Stripe hold not handled', 'Order #' + order.id + ': its held Stripe payment could not be matched to the order. ' + (kind === 'capture' ? 'Capture' : 'Release') + ' it in your Stripe dashboard.', link, SLUG);
    return;
  }
  if (pi.status !== 'requires_capture') return;
  if (kind === 'capture') {
    if (order.status !== 'wc-processing' && order.status !== 'wc-completed') return;
    const r = await api.request(rp, 'POST', 'payment_intents/' + piId + '/capture', { expand: ['latest_charge.balance_transaction'] }, { idempotencyKey: 'rpshop-stripe-capture-' + piId + '-full' });
    if (!r.ok) {
      if (api.unknown(r)) throw new Error('order #' + order.id + ': capture unclear');
      await rp.notifyAdmins('Stripe capture failed', 'Order #' + order.id + ' was not captured in Stripe: ' + r.error.message, link, SLUG);
      return;
    }
    await intents.recordMeta(rp, order, r.data, true);
    await rp.log('order #' + order.id + ': held Stripe payment captured in full (status ' + order.status + ')', 'info');
    await rp.notifyAdmins('Stripe payment captured', 'Order #' + order.id + ' was moved to ' + order.status.replace('wc-', '') + ', so its held payment was captured in full in Stripe.', link, SLUG);
  } else {
    if (order.status !== 'wc-cancelled') return;
    const r = await api.request(rp, 'POST', 'payment_intents/' + piId + '/cancel', {}, { idempotencyKey: 'rpshop-stripe-cancel-' + piId });
    if (!r.ok && api.unknown(r)) throw new Error('order #' + order.id + ': release unclear');
    if (!r.ok) await rp.notifyAdmins('Stripe hold not released', 'Order #' + order.id + ': the held payment was not released in Stripe: ' + r.error.message, link, SLUG);
    else await rp.log('order #' + order.id + ': held Stripe payment released', 'info');
  }
}

function register(rp) {
  rp.addFilter('rpshop_gateway_capture', async (res, gatewayId, a) => {
    if (!orders.GATEWAYS.includes(gatewayId)) return res;
    if ((rp.context() || {}).fired_by !== 'rp-shop' || !(await rp.currentUserCan('edit_shop_orders')) || !a) return res;
    return capture(rp, gatewayId, a);
  }, 10, 3);

  // RP Shop 0.25.0. Anyone can fire this name: sender checked, the job re-reads the order.
  rp.addAction('rpshop_order_status_changed', async (d) => {
    if ((rp.context() || {}).fired_by !== 'rp-shop' || !d || !orders.GATEWAYS.includes(String(d.payment_method))) return;
    const id = Number(d.order_id);
    if (!Number.isInteger(id) || id <= 0) return;
    const fromHeld = d.from === 'wc-on-hold' || d.from === 'wc-phauthorized';
    if ((d.to === 'wc-processing' || d.to === 'wc-completed') && fromHeld) {
      await rp.queue.push(CAPTURE_JOB, [id], { attempts: 4, backoff: [30, 300, 1800], unique: 'cap-' + id });
    } else if (d.to === 'wc-cancelled' && fromHeld) {
      await rp.queue.push(CANCEL_JOB, [id], { attempts: 4, backoff: [30, 300, 1800], unique: 'cxl-' + id });
    }
  });
  rp.addAction(CAPTURE_JOB, (id) => heldJob(rp, 'capture', id));
  rp.addAction(CANCEL_JOB, (id) => heldJob(rp, 'cancel', id));
}

module.exports = { register };
