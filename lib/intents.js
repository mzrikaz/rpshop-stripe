// Payment intents: create and confirm one for an order, check that an intent belongs to an order, and report its
// outcome to RP Shop (rpshop_payment_complete / _authorized / _pending / _failed). Used by the pay and return routes
// and the webhook; reporting twice is safe (RP Shop ignores a repeat of the same payment ID).
const api = require('./stripe-api.js');
const money = require('./money.js');
const orders = require('./orders.js');

const SLUG = 'rpshop-stripe';
const PI_RE = /^pi_[A-Za-z0-9]{6,80}$/;
const CH_RE = /^(ch|py)_[A-Za-z0-9]{6,80}$/;

const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');

// Order number suffix for the card statement ("O #123": Stripe needs a letter), as the old plugin's dynamic suffix.
function suffix(c, orderId) {
  if (!c.order_number_suffix) return undefined;
  return ('O #' + orderId).slice(0, 10);
}

function metadata(rp, order) {
  return {
    customer_name: (order.s('_billing_first_name') + ' ' + order.s('_billing_last_name')).trim().slice(0, 200),
    customer_email: order.s('_billing_email').slice(0, 200),
    site_url: home(rp).slice(0, 200),
    payment_type: 'single',
    order_id: String(order.id),
    order_key: order.s('_order_key').slice(0, 100),
    tax_amount: String(money.toStripe(order.s('_order_tax') || '0', order.s('_order_currency')) || 0),
  };
}

// Is this intent the order's? The order id and key in the intent's metadata (this plugin, and the old one since
// 10.9.0), or the intent ID stored on the order (older WooCommerce orders had no order_key in the metadata).
async function belongs(rp, pi, order) {
  if (!pi || !PI_RE.test(String(pi.id || ''))) return false;
  if (order.s('_stripe_intent_id') && pi.id === order.s('_stripe_intent_id')) return true;
  const m = pi.metadata || {};
  if (String(m.order_id || '') !== String(order.id)) return false;
  return !!m.order_key && (await rp.safeEqual(String(m.order_key), order.s('_order_key')));
}

// The idempotency key for a payment request: same click (attempt), order, card, amount and choice -> same intent (a
// retried request can't charge twice); a new click is a new try (a fixed card isn't answered with the old decline).
async function requestKey(rp, c, order, o) {
  const currency = order.s('_order_currency').toLowerCase();
  const amount = money.toStripe(order.s('_order_total'), currency);
  const fp = await rp.hash('sha256', [c.mode, order.id, o.confirmationToken || o.paymentMethod, amount, currency, o.save ? 1 : 0, o.customer || '', o.attempt || '', o.returnUrl].join('|'));
  return 'rpshop-stripe-pi-' + order.id + '-' + String(fp).slice(0, 32);
}

// The order's delivery address as Stripe's `shipping` (some methods, such as Afterpay / Clearpay, need it), or none.
function shipping(order) {
  const line1 = order.s('_shipping_address_1');
  const country = order.s('_shipping_country');
  if (!line1 || !/^[A-Z]{2}$/.test(country)) return undefined;
  // Stripe requires a name with the address: none at all -> no shipping sent.
  const name = (order.s('_shipping_first_name') + ' ' + order.s('_shipping_last_name')).trim().slice(0, 200) || (order.s('_billing_first_name') + ' ' + order.s('_billing_last_name')).trim().slice(0, 200);
  if (!name) return undefined;
  return {
    name,
    phone: order.s('_shipping_phone').slice(0, 40) || undefined,
    address: { line1: line1.slice(0, 200), line2: order.s('_shipping_address_2').slice(0, 200) || undefined, city: order.s('_shipping_city').slice(0, 100) || undefined, state: order.s('_shipping_state').slice(0, 100) || undefined, postal_code: order.s('_shipping_postcode').slice(0, 20) || undefined, country },
  };
}

// o: {confirmationToken (ctoken_, from Stripe's form: card or any method the dashboard allows) or paymentMethod (a
// saved card), customer, save, returnUrl, idempotencyKey (requestKey; a replay passes the stored one)}.
async function createAndConfirm(rp, c, order, o) {
  const currency = order.s('_order_currency').toLowerCase();
  const amount = money.toStripe(order.s('_order_total'), currency);
  if (!Number.isInteger(amount) || amount <= 0) return { ok: false, status: 400, error: { type: 'invalid', code: 'amount', message: 'This order has no amount to pay.' } };
  // The site's name from the request context (the plugin has no options permission).
  const blog = String((((rp.context() || {}).site) || {}).name || '').slice(0, 100);
  const params = {
    amount,
    currency,
    confirmation_token: o.confirmationToken || undefined,
    payment_method: o.confirmationToken ? undefined : o.paymentMethod,
    confirm: true,
    capture_method: c.capture ? 'automatic' : 'manual',
    customer: o.customer || undefined,
    setup_future_usage: o.save ? 'off_session' : undefined,
    // Which methods: the Stripe dashboard's (Settings › Payment methods), as the payment form shows them.
    automatic_payment_methods: { enabled: true },
    shipping: shipping(order),
    description: (blog ? blog + ' - ' : '') + 'Order ' + order.id,
    metadata: metadata(rp, order),
    statement_descriptor_suffix: suffix(c, order.id),
    return_url: o.returnUrl,
    // The charge comes back with its Radar outcome (a review hold is seen even if Stripe can't be read again after).
    expand: ['latest_charge'],
  };
  // Level 3 card data for US stores (level3.js). Every answer says which key and body went out (usedKey, l3:
  // 'none' | 'sent'), so the pay route stores them for a replay: a key is never sent again with another body.
  // o.l3Mode (a replay, from the stored record): 'none' sends without Level 3 (the key may be the '-nol3' one);
  // 'sent' needs the same Level 3 data again, else the replay can't be the same request: an idempotency_error answer
  // makes the pay route look the payment up instead (no second charge).
  const out = (r, usedKey, l3) => Object.assign(r, { usedKey, l3 });
  if (o.l3Mode === 'none') return out(await api.request(rp, 'POST', 'payment_intents', params, { idempotencyKey: o.idempotencyKey }), o.idempotencyKey, 'none');
  const l3 = await require('./level3.js').build(rp, c, order, amount, currency, o);
  if (o.l3Mode === 'sent' && !l3) return out({ ok: false, status: 400, error: { type: 'idempotency_error', code: 'replay_changed', decline_code: '', param: '', message: 'The earlier request can no longer be sent the same way.', payment_intent: null } }, o.idempotencyKey, 'sent');
  if (!l3) return out(await api.request(rp, 'POST', 'payment_intents', params, { idempotencyKey: o.idempotencyKey }), o.idempotencyKey, 'none');
  const r = await api.request(rp, 'POST', 'payment_intents', Object.assign({}, params, { level3: l3 }), { idempotencyKey: o.idempotencyKey });
  if (r.ok || api.unknown(r)) return out(r, o.idempotencyKey, 'sent');
  // Refused because of the Level 3 data only (as the original): sent again without it, under its own key (a refused
  // request made no payment). The account without Level 3 access is remembered for a day. Other refusals stand.
  const aboutLevel3 = /^level3/.test(String(r.error.param || ''));
  if (!aboutLevel3) return out(r, o.idempotencyKey, 'sent');
  if (r.error.code === 'parameter_unknown') await require('./level3.js').refused(rp, c);
  await rp.log('order #' + order.id + ': Stripe refused the Level 3 data (' + r.error.code + '); paying without it', 'info');
  const key2 = o.idempotencyKey ? String(o.idempotencyKey).slice(0, 240) + '-nol3' : undefined;
  return out(await api.request(rp, 'POST', 'payment_intents', params, { idempotencyKey: key2 }), key2, 'none');
}

// The intent with its charge and the charge's balance transaction (fee, net).
async function retrieve(rp, id, mode) {
  if (!PI_RE.test(String(id || ''))) return null;
  const r = await api.request(rp, 'GET', 'payment_intents/' + id, { expand: ['latest_charge.balance_transaction'] }, { mode });
  return r.ok ? r.data : null;
}

function chargeOf(pi) {
  const ch = pi && pi.latest_charge;
  return ch && typeof ch === 'object' ? ch : null;
}

// The charge ID whether latest_charge was expanded or not ('' when none).
function chargeId(pi) {
  const lc = pi && pi.latest_charge;
  const id = lc && typeof lc === 'object' ? lc.id : lc;
  return CH_RE.test(String(id || '')) ? String(id) : '';
}

// _stripe_* meta as WooCommerce Stripe Gateway wrote it.
async function recordMeta(rp, order, pi, captured) {
  const ch = chargeOf(pi);
  const bt = ch && ch.balance_transaction && typeof ch.balance_transaction === 'object' ? ch.balance_transaction : null;
  const pm = pi.payment_method && typeof pi.payment_method === 'object' ? pi.payment_method.id : pi.payment_method;
  const card = ch && ch.payment_method_details && ch.payment_method_details.card;
  const values = {
    _stripe_intent_id: pi.id,
    _stripe_customer_id: typeof pi.customer === 'string' ? pi.customer : pi.customer && pi.customer.id,
    _stripe_source_id: typeof pm === 'string' ? pm : undefined,
    _stripe_charge_captured: captured ? 'yes' : 'no',
    _stripe_card_brand: card && card.brand ? String(card.brand) : undefined,
    _stripe_upe_payment_type: ch && ch.payment_method_details ? String(ch.payment_method_details.type || '') : undefined,
  };
  if (bt) Object.assign(values, { _stripe_fee: money.decimal(bt.fee, bt.currency), _stripe_net: money.decimal(bt.net, bt.currency), _stripe_currency: String(bt.currency || '').toUpperCase() });
  await orders.writeMeta(rp, order.id, values);
}

// Radar holds the charge for manual review: told to RP Shop before the payment, so a missed review.opened webhook
// can't leave it Processing. RP Shop ignores repeats, and never reopens a review it saw closed.
async function heldForReview(rp, order, pi) {
  let ch = chargeOf(pi);
  // Only the charge's id here (an intent not expanded): its outcome is read, so a review hold is never missed.
  if (!ch && chargeId(pi)) {
    // In the payment's own mode (a webhook or an older order can be of the other one).
    const r = await api.request(rp, 'GET', 'charges/' + chargeId(pi), {}, { mode: pi.livemode === true ? 'live' : pi.livemode === false ? 'test' : undefined });
    ch = r.ok ? r.data : null;
    if (!ch) await rp.log('order #' + order.id + ': charge not readable, Radar review hold not checked (the review webhook still applies it)', 'warning');
  }
  const rv = ch && (typeof ch.review === 'string' ? ch.review : ch.review && ch.review.id);
  if (!ch || !ch.outcome || ch.outcome.type !== 'manual_review' || !/^prv_[A-Za-z0-9]{6,80}$/.test(String(rv || ''))) return;
  await rp.doAction('rpshop_payment_review', {
    gateway: order.s('_payment_method') || 'stripe', order_id: order.id, order_key: order.s('_order_key'),
    transaction_id: ch.id, payment_intent: pi.id, review_id: String(rv), status: 'opened', reason: 'manual_review', closed_reason: '',
  });
}

// Reports the intent's state to RP Shop. Returns 'paid' | 'authorized' | 'pending' | 'failed' | 'action' | 'other'.
async function report(rp, order, pi) {
  const base = { gateway: order.s('_payment_method') || 'stripe', order_id: order.id, order_key: order.s('_order_key') };
  const cur = String(pi.currency || '').toUpperCase();
  const chId = chargeId(pi);
  if (pi.status === 'succeeded') {
    await recordMeta(rp, order, pi, true);
    // Review first (as WooCommerce, which skips payment_complete while Radar reviews): the order isn't paid yet, so
    // RP Shop only marks the review, and the payment below goes On hold without the customer's processing email.
    await heldForReview(rp, order, pi);
    await rp.doAction('rpshop_payment_complete', Object.assign(base, {
      transaction_id: chId || pi.id,
      amount: money.fromStripe(pi.amount_received || pi.amount, cur),
      currency: cur,
      message: 'Stripe charge complete (Charge ID: ' + (chId || pi.id) + ')',
    }));
    return 'paid';
  }
  if (pi.status === 'requires_capture') {
    await recordMeta(rp, order, pi, false);
    // A held card payment under review: marked now, so its capture later goes On hold (not Processing).
    await heldForReview(rp, order, pi);
    await rp.doAction('rpshop_payment_authorized', Object.assign(base, {
      transaction_id: chId || pi.id,
      authorization_token: pi.id,
      amount: money.fromStripe(pi.amount_capturable || pi.amount, cur),
      currency: cur,
      message: 'Stripe charge authorized (Charge ID: ' + (chId || pi.id) + '). Capture it from the order screen within 7 days.',
    }));
    return 'authorized';
  }
  if (pi.status === 'processing') {
    await orders.writeMeta(rp, order.id, { _stripe_intent_id: pi.id });
    await rp.doAction('rpshop_payment_pending', Object.assign(base, { transaction_id: chId || pi.id, message: 'Stripe is processing the payment.' }));
    return 'pending';
  }
  if (pi.status === 'requires_payment_method' && pi.last_payment_error) {
    await rp.doAction('rpshop_payment_failed', Object.assign(base, { status: 'failed', reason: String(pi.last_payment_error.message || 'The payment was declined.').slice(0, 200) }));
    return 'failed';
  }
  // Vouchers (Boleto, OXXO, Multibanco, Konbini), bank transfers and ACH micro-deposits: paid later, outside the site.
  // The order waits On hold (RP Shop's "pending") with the voucher page noted; Stripe's webhook completes or fails it.
  const na = pi.status === 'requires_action' && pi.next_action ? pi.next_action : null;
  if (na && LATER.includes(String(na.type))) {
    const d = na[na.type] || {};
    const url = String(d.hosted_voucher_url || d.hosted_instructions_url || d.hosted_verification_url || '');
    const safeUrl = /^https:\/\/([a-z0-9-]+\.)*stripe\.com\/[^\s"'<>]{1,400}$/i.test(url) ? url : '';
    const values = { _stripe_intent_id: pi.id, _rpshop_stripe_voucher_url: safeUrl || undefined };
    if (na.type === 'multibanco_display_details') values._stripe_multibanco = JSON.stringify({ entity: String(d.entity || '').slice(0, 20), reference: String(d.reference || '').slice(0, 40), amount: money.fromStripe(pi.amount, cur), expires_at: Number(d.expires_at) || 0 });
    await orders.writeMeta(rp, order.id, values);
    await rp.doAction('rpshop_payment_pending', Object.assign(base, { transaction_id: pi.id, message: ('Waiting for the customer to pay (' + LATER_LABEL[na.type] + ')' + (safeUrl ? ': ' + safeUrl : '.')).slice(0, 200) }));
    return 'pending';
  }
  // Cancelled (an unpaid voucher expired, or cancelled in Stripe): RP Shop fails it only if it was still waiting.
  if (pi.status === 'canceled') {
    await rp.doAction('rpshop_payment_failed', Object.assign(base, { status: 'cancelled', reason: 'The payment was cancelled or expired before it was paid.' }));
    return 'failed';
  }
  if (pi.status === 'requires_action' || pi.status === 'requires_confirmation') return 'action';
  return 'other';
}

// Next actions that mean "the customer pays later, outside the site".
const LATER_LABEL = {
  boleto_display_details: 'Boleto voucher',
  oxxo_display_details: 'OXXO voucher',
  multibanco_display_details: 'Multibanco reference',
  konbini_display_details: 'Konbini voucher',
  display_bank_transfer_instructions: 'bank transfer',
  verify_with_microdeposits: 'bank account check by micro-deposits',
};
const LATER = Object.keys(LATER_LABEL);

module.exports = { createAndConfirm, requestKey, retrieve, report, belongs, recordMeta, chargeOf, chargeId, PI_RE, CH_RE, SLUG, home };
