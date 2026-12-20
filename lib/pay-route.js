// POST /rpshop-stripe/pay (JSON, from assets/pay.js on RP Shop's order-pay page): creates and confirms the order's
// payment intent with the card the Payment Element made (or a saved card), then reports the outcome to RP Shop.
// GET /rpshop-stripe/return: where Stripe sends the shopper back after 3D Secure or a bank page; checks the intent
// on Stripe's side, reports it, and goes on to the order's thank-you page.
const settings = require('./settings.js');
const orders = require('./orders.js');
const intents = require('./intents.js');
const customer = require('./customer.js');
const cards = require('./saved-cards.js');
const api = require('./stripe-api.js');

const PAY_PATH = '/rpshop-stripe/pay';
const RETURN_PATH = '/rpshop-stripe/return';
const PM_RE = /^pm_[A-Za-z0-9]{6,80}$/;
const CTOKEN_RE = /^ctoken_[A-Za-z0-9]{6,80}$/;
// A saved card (pm_) or a confirmation token from the payment form (ctoken_), as createAndConfirm takes it.
const source = (id) => (CTOKEN_RE.test(String(id)) ? { confirmationToken: String(id) } : { paymentMethod: String(id) });
const KEY_RE = /^[A-Za-z0-9_]{4,80}$/;
const PAYABLE = ['wc-pending', 'wc-failed'];
const GROUP = 'rpshop-stripe';
const ATTEMPT_RE = /^[A-Za-z0-9-]{8,64}$/;

const json = (status, body) => ({ status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });
const ip = (rp) => String((rp.request() || {}).ip || 'unknown');

// Only addresses on this site (the order's thank-you page): never another host. No site address known: none.
function sameSite(rp, url) {
  const home = intents.home(rp);
  const u = String(url || '');
  if (!/^https?:\/\/[^/\s\\@]+(\/[^\s\\]*)?\/$/.test(home)) return '';
  if (!u.startsWith(home) || /[\s\\<>"']/.test(u) || u.length > 600) return '';
  // After the site address: a path, never "//host".
  if (/^[/\\]/.test(u.slice(home.length))) return '';
  return u;
}

// The submitted JSON: what the core parsed, or the raw body (at most 20 KB, a plain object only).
function body(req) {
  if (req.post && typeof req.post === 'object' && !Array.isArray(req.post) && Object.keys(req.post).length) return req.post;
  if (typeof req.body === 'string' && req.body.length < 20000) {
    try {
      const b = JSON.parse(req.body);
      if (b && typeof b === 'object' && !Array.isArray(b)) return b;
    } catch (e) { /* not JSON */ }
  }
  return {};
}

// Card testing: declines counted per visitor and per order; past the limit, no more tries for an hour (a day per order).
async function declineBlocked(rp, orderId) {
  try {
    return !!((await rp.cache.get('decline-block:' + ip(rp), GROUP)) || (await rp.cache.get('decline-block-order:' + orderId, GROUP)));
  } catch (e) { return false; }
}
async function countDecline(rp, orderId) {
  const a = await rp.rateLimit('rpshop-stripe-decline:' + ip(rp), 5, 3600);
  if (a && a.allowed === false) await rp.cache.set('decline-block:' + ip(rp), 1, { group: GROUP, ttl: 3600 });
  const b = await rp.rateLimit('rpshop-stripe-decline-order:' + orderId, 5, 86400);
  if (b && b.allowed === false) await rp.cache.set('decline-block-order:' + orderId, 1, { group: GROUP, ttl: 86400 });
}

// The order's earlier intent (this plugin keeps its ID): already paid -> report it; waiting for the shopper (3D Secure
// left open) -> cancel it, so a new card can't add a second charge. Returns 'paid' | 'clear' | 'unknown'.
async function settlePrevious(rp, order) {
  const id = order.s('_stripe_intent_id');
  if (!intents.PI_RE.test(id)) return 'clear';
  const pi = await intents.retrieve(rp, id);
  if (!pi) return 'unknown';
  if (!(await intents.belongs(rp, pi, order))) return 'clear';
  if (['succeeded', 'requires_capture', 'processing'].includes(pi.status)) {
    await intents.report(rp, order, pi);
    return 'paid';
  }
  if (['requires_action', 'requires_confirmation', 'requires_payment_method'].includes(pi.status)) {
    // Marked first, so the webhook knows this cancel is ours (a new try follows), not one that should fail the order.
    try { await rp.cache.set('abandoned:' + id, 1, { group: GROUP, ttl: 7 * 86400 }); } catch (e) { /* the order is waiting anyway */ }
    const r = await api.request(rp, 'POST', 'payment_intents/' + id + '/cancel', { cancellation_reason: 'abandoned' }, { idempotencyKey: 'rpshop-stripe-abandon-' + id });
    if (r.ok) return 'clear';
    if (api.unknown(r)) return 'unknown';
    // Refused: it may have just been paid. Look again.
    const again = await intents.retrieve(rp, id);
    if (again && ['succeeded', 'requires_capture', 'processing'].includes(again.status)) {
      await intents.report(rp, order, again);
      return 'paid';
    }
    return again && again.status === 'canceled' ? 'clear' : 'unknown';
  }
  return 'clear';
}
const received = (rp, order) => intents.home(rp) + 'checkout/order-received/' + order.id + '/?key=' + encodeURIComponent(order.s('_order_key'));
const returnUrl = (rp, order, to) => intents.home(rp) + RETURN_PATH.slice(1) + '?order_id=' + order.id + '&key=' + encodeURIComponent(order.s('_order_key')) + '&to=' + encodeURIComponent(to);

// May this signed-in shopper use or keep saved cards on this order? (RP Shop's rule: own order, placed on /checkout/.)
function cardsAllowed(rp, c, order) {
  const uid = Number((((rp.context() || {}).user) || {}).id) || 0;
  return !!(c.saved_cards && uid > 0 && uid === Number(order.s('_customer_user')) && order.s('_created_via') === 'checkout' && order.s('_rps_checkout_page') === 'checkout');
}

const SAY = {
  busy: 'Too many attempts. Please wait a few minutes and try again.',
  expired: 'This page has expired. Please reload it and try again.',
  gone: 'This order can no longer be paid here. Please reload the page.',
  closed: 'Card payments are not available right now. Please contact us.',
  unknown: 'We could not reach the card processor. Please check your email for a payment confirmation before trying again.',
  failed: 'The payment could not be completed. Please try again or use another card.',
};

// '-nol3': the same request sent again without Level 3 data (intents.createAndConfirm).
const IK_RE = /^rpshop-stripe-pi-\d{1,10}-[0-9a-f]{32}(-nol3)?$/;
const PAID = ['succeeded', 'requires_capture', 'processing'];

// An intent found for the order: paid -> reported ('paid'); otherwise its ID kept on the order ('resolved', or
// 'unknown' when it couldn't be saved: settlePrevious must be able to find it before a new intent is made).
async function adopt(rp, order, pi) {
  if (!pi || !(await intents.belongs(rp, pi, order))) return 'resolved';
  if (PAID.includes(pi.status)) {
    await intents.report(rp, order, (await intents.retrieve(rp, pi.id)) || pi);
    return 'paid';
  }
  return (await orders.writeMeta(rp, order.id, { _stripe_intent_id: pi.id })) ? 'resolved' : 'unknown';
}

// The newest intent Stripe has for this order (search by metadata), for an unclear request older than its idempotency
// window (24 h). Stripe's search may be unavailable for an account: then the admins are told and nothing is assumed.
async function findByOrder(rp, order) {
  const key = order.s('_order_key');
  // The order key narrows it to this site's order (only quoted when it has no quotes: KEY_RE).
  const q = "metadata['order_id']:'" + order.id + "'" + (KEY_RE.test(key) ? " AND metadata['order_key']:'" + key + "'" : '');
  const r = await api.request(rp, 'GET', 'payment_intents/search', { query: q, limit: 20 });
  if (!r.ok) return { error: r };
  // Another site on the same Stripe account can have the same order number: only this order's intents count.
  const mine = [];
  for (const pi of (Array.isArray(r.data.data) ? r.data.data : []).slice(0, 20)) if (await intents.belongs(rp, pi, order)) mine.push(pi);
  mine.sort((a, b) => Number(b.created || 0) - Number(a.created || 0));
  // A paid one first (that money must be recorded), else the newest.
  return { pi: mine.find((p) => PAID.includes(p.status)) || mine[0] || null };
}

// Looks the order's intent up instead of replaying (a replay can't tell more). Search may lag: not before 5 minutes.
async function lookUp(rp, order, u, link, clear) {
  if (Date.now() - Number(u.at) < 5 * 60000) return 'unknown';
  const f = await findByOrder(rp, order);
  if (f.error) {
    if (api.unknown(f.error)) return 'unknown';
    // Search not available: no new card payment for a day (Stripe's idempotency window), staff check meanwhile.
    // cache.set answers {error} / {ok: false} / null on failure rather than throwing.
    let paused = false;
    try {
      const s = await rp.cache.set('unclear-block:' + order.id, 1, { group: GROUP, ttl: 86400 });
      paused = !!s && !s.error && s.ok !== false;
    } catch (e) { paused = false; }
    // Notified on every such try when no pause could be stored (bounded by the per-order limit): better twice than never.
    await rp.notifyAdmins('Check a Stripe payment', 'Order #' + order.id + ': an earlier card payment had no answer from Stripe. ' + (paused ? 'Card payment for this order is paused for a day' : 'Card payment for this order stays on hold until it is settled (you may get this notice again)') + ': check the order in your Stripe dashboard before shipping.', link, 'rpshop-stripe');
    // No pause stored: keep the record, so every try comes back here instead of making a new payment.
    if (paused) await clear('resolved');
    return 'unknown';
  }
  if (!f.pi) await rp.notifyAdmins('Check a Stripe payment', 'Order #' + order.id + ': an earlier card payment had no answer from Stripe and no payment was found for it. Check your Stripe dashboard to be sure.', link, 'rpshop-stripe');
  return clear(await adopt(rp, order, f.pi));
}

// A create request Stripe didn't answer (order meta _rpshop_stripe_unclear): within 23 hours sent again with the very
// same key and values (Stripe returns what it did then); later, looked up by order.
// 'none' | 'paid' | 'resolved' | 'unknown' | 'blocked' (a replayed decline reached the decline limit).
async function resolveUnclear(rp, c, order) {
  const raw = order.s('_rpshop_stripe_unclear');
  if (!raw) return 'none';
  const clear = async (outcome) => {
    if (outcome !== 'unknown') await orders.clearMeta(rp, order.id, '_rpshop_stripe_unclear');
    return outcome;
  };
  const link = rp.adminUrl('page?page=rp-shop-orders&order=' + order.id);
  let u = null;
  try { u = JSON.parse(raw); } catch (e) { u = null; }
  const valid = u && IK_RE.test(String(u.ik || '')) && (PM_RE.test(String(u.pm || '')) || CTOKEN_RE.test(String(u.pm || ''))) && Number.isFinite(Number(u.at));
  if (!valid) {
    await rp.notifyAdmins('Check a Stripe payment', 'Order #' + order.id + ': an earlier card payment had no answer from Stripe and its record is unreadable. Check the order in your Stripe dashboard.', link, 'rpshop-stripe');
    await clear('resolved');
    return 'unknown';
  }
  if (Date.now() - Number(u.at) > 23 * 3600000) return lookUp(rp, order, u, link, clear);
  const cus = customer.CUS_RE.test(String(u.cus || '')) ? String(u.cus) : '';
  const to = sameSite(rp, u.to) || received(rp, order);
  // The very same body as the first time: with or without Level 3 as it went out (records before 0.7.0 had none).
  const r = await intents.createAndConfirm(rp, c, order, Object.assign(source(u.pm), { customer: cus, save: !!u.save, returnUrl: returnUrl(rp, order, to), idempotencyKey: u.ik, l3Mode: u.l3 === 'sent' ? 'sent' : 'none' }));
  // Stripe keeps the first answer of a key, errors included: a stored 5xx or changed values (idempotency_error)
  // can't be replayed to an answer, so the intent is looked up instead.
  if ((!r.ok && r.status >= 500) || (!r.ok && r.error.type === 'idempotency_error')) return lookUp(rp, order, u, link, clear);
  if (api.unknown(r)) return 'unknown';
  if (!r.ok && r.error.type === 'card_error') {
    // The earlier try was declined: recorded like any decline, and the limit applies before a new try.
    const pi = r.error.payment_intent;
    if (pi && (await intents.belongs(rp, pi, order))) await intents.report(rp, order, pi);
    await countDecline(rp, order.id);
    const outcome = await adopt(rp, order, pi);
    await clear(outcome);
    return (await declineBlocked(rp, order.id)) ? 'blocked' : outcome;
  }
  return clear(await adopt(rp, order, r.ok ? r.data : r.error.payment_intent));
}

async function pay(rp, req) {
  const rl = await rp.rateLimit('rpshop-stripe-pay:' + ip(rp), 30, 600);
  if (rl && rl.allowed === false) return json(429, { error: SAY.busy });
  const p = body(req);
  const orderId = Number(p.order_id);
  if (!Number.isInteger(orderId) || orderId <= 0 || !KEY_RE.test(String(p.key || ''))) return json(400, { error: SAY.gone });
  if (!(await rp.verifyNonce(String(p.nonce || ''), 'rpshop-stripe-pay-' + orderId))) return json(403, { error: SAY.expired });
  return payOrder(rp, p);
}

// Pays order p.order_id (key p.key) with p.confirmation_token or p.saved. Callers check the request first: pay() the
// nonce; express-route.js the site origin, and that RP Shop just made this order for the request.
async function payOrder(rp, p) {
  const orderId = Number(p.order_id);
  if (!Number.isInteger(orderId) || orderId <= 0 || !KEY_RE.test(String(p.key || ''))) return json(400, { error: SAY.gone });
  const perOrder = await rp.rateLimit('rpshop-stripe-pay-order:' + orderId, 10, 600);
  if (perOrder && perOrder.allowed === false) return json(429, { error: SAY.busy });
  if (await declineBlocked(rp, orderId)) return json(429, { error: SAY.busy });
  let blocked = null;
  try { blocked = await rp.cache.get('unclear-block:' + orderId, GROUP); } catch (e) { blocked = null; }
  if (blocked) return json(502, { error: SAY.unknown });
  const order = await orders.withKey(rp, orderId, p.key);
  // Never after a lost dispute (RP Shop 0.27.0: the payment was taken back).
  if (!order || !orders.ours(order) || !PAYABLE.includes(order.status) || order.s('_rps_dispute_lost')) return json(409, { error: SAY.gone });
  const c = await settings.load(rp);
  if (!c.enabled || !c.ready) return json(503, { error: SAY.closed });
  if (!ATTEMPT_RE.test(String(p.attempt || ''))) return json(400, { error: SAY.expired });

  const allowed = cardsAllowed(rp, c, order);
  const billing = { name: (order.s('_billing_first_name') + ' ' + order.s('_billing_last_name')).trim(), email: order.s('_billing_email'), phone: order.s('_billing_phone') };
  let cus = '';
  let pm = '';
  let save = false;
  try {
    // Signed-in shoppers get a Stripe customer (as the old plugin did); guests pay without one.
    if (Number(order.s('_customer_user')) > 0 && Number((((rp.context() || {}).user) || {}).id) === Number(order.s('_customer_user'))) {
      cus = await customer.forUser(rp, c.mode, order.s('_customer_user'), true, billing);
    }
  } catch (e) {
    return json(503, { error: SAY.unknown });
  }
  if (p.saved) {
    // Saved cards only here (as the form offers): bank debits and Link saved in My account aren't paid with here.
    if (!allowed || !cus || !(await cards.owns(rp, cus, String(p.saved), { cardOnly: true }))) return json(400, { error: 'That saved card cannot be used. Please enter your card details.' });
    pm = String(p.saved);
  } else {
    // A confirmation token from Stripe's form (any method the dashboard allows; it carries mandates and wallet data).
    if (!CTOKEN_RE.test(String(p.confirmation_token || ''))) return json(400, { error: SAY.failed });
    pm = String(p.confirmation_token);
    save = !!(p.save === true || p.save === '1') && allowed && !!cus;
  }
  const to = sameSite(rp, p.return_to) || received(rp, order);
  const earlier = await resolveUnclear(rp, c, order);
  if (earlier === 'unknown') return json(502, { error: SAY.unknown });
  if (earlier === 'paid') return json(200, { redirect: to });
  if (earlier === 'blocked') return json(429, { error: SAY.busy });
  const prev = await settlePrevious(rp, earlier === 'resolved' ? (await orders.get(rp, order.id)) || order : order);
  if (prev === 'paid') return json(200, { redirect: to });
  if (prev === 'unknown') return json(502, { error: SAY.unknown });
  // The same shopper paid for the same items moments ago (a lost answer, then a new order): no second charge, the
  // paid order is shown instead (duplicate.js, as WooCommerce Stripe Gateway 11.x).
  const dup = require('./duplicate.js');
  const paidBefore = await dup.earlierPaid(rp, c.mode, order);
  if (paidBefore) {
    await rp.log('order #' + order.id + ': not charged, the same purchase was paid as order #' + paidBefore.id + ' just before', 'info');
    // Signed-in: their own paid order. Guests: never another order's page (a shared address is no proof); a message.
    if (Number(order.s('_customer_user')) > 0) return json(200, { redirect: received(rp, paidBefore) + '&rps_duplicate=1' });
    return json(409, { error: 'We already received a payment for these items a moment ago, so you were not charged again. Please check your email for the order confirmation.' });
  }
  // Worked out before the charging mark, so nothing between the mark and its release can throw.
  const ask = Object.assign(source(pm), { customer: cus, save, returnUrl: returnUrl(rp, order, to) });
  ask.idempotencyKey = await intents.requestKey(rp, c, order, Object.assign({ attempt: String(p.attempt) }, ask));
  if (await dup.busyElsewhere(rp, c.mode, order)) return json(409, { error: 'A payment for these items is already on its way. Please wait a moment and check your email before trying again.' });
  let r;
  try {
    r = await intents.createAndConfirm(rp, c, order, ask);
  } finally {
    await dup.doneCharging(rp, c.mode, order);
  }
  if (save && cus) await cards.forget(rp, c.mode, cus);
  // The intent's ID on the order at once (settlePrevious finds it on the next try).
  const made = r.ok ? r.data : r.error.payment_intent;
  if (made && intents.PI_RE.test(String(made.id || ''))) await orders.writeMeta(rp, order.id, { _stripe_intent_id: made.id });
  if (!r.ok) {
    if (api.unknown(r)) {
      // Stripe may have charged: the next try asks again with the same request before anything new.
      // The key and body that really went out (a Level 3 refusal is retried under its own key, without Level 3).
      const kept = await orders.writeMeta(rp, order.id, { _rpshop_stripe_unclear: JSON.stringify({ ik: r.usedKey || ask.idempotencyKey, l3: r.l3 === 'sent' ? 'sent' : 'none', at: Date.now(), pm, cus, save: save ? 1 : 0, to }) });
      if (!kept) {
        // No record to replay: block new tries for a day, Stripe's idempotency window (no second charge meanwhile).
        try { await rp.cache.set('unclear-block:' + order.id, 1, { group: GROUP, ttl: 86400 }); } catch (e) { /* notice below */ }
        await rp.notifyAdmins('Check a Stripe payment', 'Order #' + order.id + ': Stripe did not answer a card payment and the retry record could not be saved. Check the order in your Stripe dashboard.', rp.adminUrl('page?page=rp-shop-orders&order=' + order.id), 'rpshop-stripe');
      }
      return json(502, { error: SAY.unknown });
    }
    // A declined card: the intent comes with the error. Recorded as a failed attempt (the order stays payable).
    if (r.error.payment_intent && (await intents.belongs(rp, r.error.payment_intent, order))) await intents.report(rp, order, r.error.payment_intent);
    if (r.error.type === 'card_error') {
      await countDecline(rp, order.id);
      return json(402, { error: r.error.message || SAY.failed });
    }
    if (r.error.code === 'amount_too_small' || r.error.code === 'amount_too_large') return json(400, { error: 'This payment method can\'t take this order amount. Please choose another one, or contact us.' });
    await rp.log('order #' + order.id + ': Stripe refused the payment request (' + r.error.type + ' ' + r.error.code + ')', 'warning');
    return json(400, { error: SAY.failed });
  }
  const pi = r.data;
  if (pi.status === 'requires_action') return json(200, { action: 'next', client_secret: String(pi.client_secret || ''), return_url: returnUrl(rp, order, to) });
  const full = (await intents.retrieve(rp, pi.id)) || pi;
  const outcome = await intents.report(rp, order, full);
  if (outcome === 'failed') {
    await countDecline(rp, order.id);
    return json(402, { error: String((full.last_payment_error && full.last_payment_error.message) || SAY.failed).slice(0, 200) });
  }
  // Anything else (cancelled, needs another card) is not a payment: the shopper stays on the page.
  if (!['paid', 'authorized', 'pending'].includes(outcome)) return json(402, { error: SAY.failed });
  await dup.remember(rp, c.mode, (await orders.get(rp, order.id)) || order);
  return json(200, { redirect: to });
}

async function back(rp, req) {
  const g = req.params || {};
  const rl = await rp.rateLimit('rpshop-stripe-return:' + ip(rp), 60, 600);
  const order = rl && rl.allowed === false ? null : await orders.withKey(rp, Number(g.order_id), String(g.key || ''));
  if (!order || !orders.ours(order)) return { status: 303, headers: { Location: intents.home(rp) } };
  const to = sameSite(rp, g.to) || received(rp, order);
  const id = String(g.payment_intent || '');
  if (intents.PI_RE.test(id)) {
    const pi = await intents.retrieve(rp, id);
    // A payment that went through counts whatever intent it was; anything else only for the order's current intent
    // (an old cancelled one must not fail an order waiting for a newer voucher).
    const current = !!pi && pi.id === order.s('_stripe_intent_id');
    if (pi && (await intents.belongs(rp, pi, order)) && (current || ['succeeded', 'requires_capture', 'processing'].includes(pi.status))) {
      const outcome = await intents.report(rp, order, pi);
      // Paid after 3D Secure or a bank page: remembered against a second charge of the same purchase.
      if (['paid', 'authorized', 'pending'].includes(outcome)) {
        const c = await settings.load(rp);
        await require('./duplicate.js').remember(rp, c.mode, (await orders.get(rp, order.id)) || order);
      }
    }
    else if (pi && !(await intents.belongs(rp, pi, order))) await rp.log('order #' + order.id + ': return with an intent of another order ignored', 'warning');
  }
  return { status: 303, headers: { Location: to, 'Cache-Control': 'no-store' } };
}

function register(rp) {
  // Same-site fetch from the order-pay page: the core's CSRF rule applies, plus the nonce and the order key.
  rp.registerPage(PAY_PATH, (req) => pay(rp, req), ['POST']);
  // Stripe's redirect back (a top-level GET from the bank or Stripe page).
  rp.registerPage(RETURN_PATH, (req) => back(rp, req), ['GET']);
}

module.exports = { register, cardsAllowed, payOrder, declineBlocked, countDecline, body, json, sameSite, SAY, CTOKEN_RE, ATTEMPT_RE, PAY_PATH };
