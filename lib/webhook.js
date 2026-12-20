// POST /rpshop-stripe/webhook: Stripe's events, checked with the endpoint's signing secret (HMAC-SHA256 of
// "<timestamp>.<raw body>", 5 minute tolerance) before anything is read. Every event is checked again on Stripe's
// side (the intent is fetched fresh) and against the order (order id + key in the intent's metadata).
// Answers 200 for events it has nothing to do with; 500 when an event couldn't be handled, so Stripe sends it again.
const settings = require('./settings.js');
const orders = require('./orders.js');
const intents = require('./intents.js');
const api = require('./stripe-api.js');
const money = require('./money.js');

const PATH = '/rpshop-stripe/webhook';
const SLUG = 'rpshop-stripe';
const GROUP = 'rpshop-stripe';
const TOLERANCE = 300;
const MAX_BODY = 512 * 1024;
const REFUND_RE = /^(re|pyr)_[A-Za-z0-9]{6,80}$/;
const text = (status, body) => ({ status, headers: { 'Content-Type': 'text/plain' }, body });

function header(req, name) {
  const h = req.headers || {};
  for (const k of Object.keys(h)) if (k.toLowerCase() === name) return String(Array.isArray(h[k]) ? h[k][0] : h[k]);
  return '';
}

// Which mode's secret signed it: 'test' | 'live' | ''.
async function verify(rp, c, body, sig) {
  const parts = sig.split(',').map((x) => x.trim().split('='));
  const t = (parts.find((p) => p[0] === 't') || [])[1] || '';
  const v1 = parts.filter((p) => p[0] === 'v1' && /^[0-9a-f]{64}$/.test(p[1] || '')).map((p) => p[1]).slice(0, 5);
  if (!/^\d{9,11}$/.test(t) || !v1.length || Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE) return '';
  for (const mode of ['test', 'live']) {
    const secret = c.webhook_secrets[mode];
    if (!/^whsec_[A-Za-z0-9+/=_-]{8,200}$/.test(secret)) continue;
    const want = await rp.hmac('sha256', secret, t + '.' + body);
    for (const got of v1) if (await rp.safeEqual(want, got)) return mode;
  }
  return '';
}

// The order an intent or charge names, if it is this gateway's and the key matches.
async function orderOf(rp, obj) {
  const m = (obj && obj.metadata) || {};
  const id = Number(m.order_id);
  if (!Number.isInteger(id) || id <= 0) return null;
  const order = await orders.get(rp, id);
  if (!orders.ours(order) || !m.order_key || !(await rp.safeEqual(String(m.order_key), order.s('_order_key')))) return null;
  return order;
}

async function onIntent(rp, mode, obj, type) {
  const order = await orderOf(rp, obj);
  if (!order) return;
  // A late failure of an intent the order no longer uses (replaced by a newer try) must not fail the order.
  const current = order.s('_stripe_intent_id');
  if ((type === 'payment_intent.payment_failed' || type === 'payment_intent.canceled' || type === 'payment_intent.requires_action') && current && obj.id !== current) return;
  const pi = await intents.retrieve(rp, obj.id, mode);
  if (!pi) throw new Error('intent not readable');
  await intents.report(rp, order, pi);
}

async function onCaptured(rp, mode, ch) {
  const order = await orderOf(rp, ch);
  if (!order || !intents.PI_RE.test(String(ch.payment_intent || ''))) return;
  const pi = await intents.retrieve(rp, ch.payment_intent, mode);
  if (!pi) throw new Error('intent not readable');
  if (order.status === 'wc-phauthorized') return void (await intents.report(rp, order, pi));
  if (order.s('_stripe_charge_captured') === 'no') {
    // An old held order captured in the Stripe dashboard: record it; staff move the order on.
    await intents.recordMeta(rp, order, pi, true);
    await rp.notifyAdmins('Payment captured in Stripe', 'Order #' + order.id + ' was captured in your Stripe dashboard. Move the order on when ready.', rp.adminUrl('page?page=rp-shop-orders&order=' + order.id), SLUG);
  }
}

async function onRefund(rp, mode, ch) {
  const order = await orderOf(rp, ch);
  if (!order) return;
  const tx = order.s('_transaction_id');
  // RP Shop records only refunds of the order's own payment.
  if (!tx || (tx !== ch.id && tx !== String(ch.payment_intent || ''))) return;
  const r = await api.request(rp, 'GET', 'refunds', { charge: ch.id, limit: 100 }, { mode });
  if (!r.ok) throw new Error('refunds not readable');
  const list = (Array.isArray(r.data.data) ? r.data.data : []).filter((re) => REFUND_RE.test(String(re.id)));
  const link = rp.adminUrl('page?page=rp-shop-orders&order=' + order.id);
  for (const re of list) {
    if (re.status === 'failed') {
      // Notice and emails once per refund: emails.js claims it (rate limit 1 per 30 days) and checks the order's record.
      await require('./emails.js').refundFailed(rp, order, re, link);
      continue;
    }
    // Pending refunds are recorded when they succeed (charge.refund.updated / refund.updated), never before.
    if (re.status !== 'succeeded') continue;
    await rp.doAction('rpshop_payment_refunded', {
      gateway: order.s('_payment_method'),
      order_id: order.id,
      transaction_id: tx,
      refund_id: re.id,
      amount: money.fromStripe(re.amount, re.currency),
      currency: String(re.currency || '').toUpperCase(),
      reason: String((re.metadata && re.metadata.reason) || re.reason || '').slice(0, 300),
    });
  }
}

// Only Stripe's "no such object" (404), or no secret key for the event's mode (nothing to read it with), means
// nothing to do here; every other failure (no answer, 401, 403, 429, 5xx) is retried: the event answers 500.
const notOurs = (r) => r.status === 404 || !!(r.error && (r.error.code === 'resource_missing' || r.error.code === 'no_key'));

async function onDispute(rp, mode, d, closed, replay) {
  const chId = String(d.charge || '');
  if (!intents.CH_RE.test(chId)) return;
  const r = await api.request(rp, 'GET', 'charges/' + chId, {}, { mode });
  const order = r.ok ? await orderOf(rp, r.data) : null;
  if (!r.ok && !notOurs(r)) throw new Error('charge not readable');
  const amount = money.fromStripe(d.amount, d.currency) + ' ' + String(d.currency || '').toUpperCase();
  const tx = order ? order.s('_transaction_id') : '';
  // The order's own payment: RP Shop moves it (On hold, back, or Failed) and notes it (RP Shop 0.27.0).
  if (order && tx && (tx === chId || tx === String(r.data.payment_intent || '')) && /^(dp|du)_[A-Za-z0-9]{6,80}$/.test(String(d.id || ''))) {
    const status = !closed ? 'opened' : d.status === 'won' ? 'won' : d.status === 'lost' ? 'lost' : 'closed';
    await rp.doAction('rpshop_payment_disputed', {
      gateway: order.s('_payment_method'),
      order_id: order.id,
      order_key: order.s('_order_key'),
      transaction_id: tx,
      dispute_id: d.id,
      status,
      amount: money.fromStripe(d.amount, d.currency),
      currency: String(d.currency || '').toUpperCase(),
      reason: String(d.reason || '').slice(0, 40),
      needs_response: ['needs_response', 'warning_needs_response'].includes(String(d.status || '')) ? '1' : '',
    });
    return;
  }
  // No order of this store matches (or an old payment): tell the admins only (never for a replayed event: it may be
  // another site's on the same Stripe account).
  if (replay) return;
  const where = order ? 'order #' + order.id : 'charge ' + chId;
  const link = order ? rp.adminUrl('page?page=rp-shop-orders&order=' + order.id) : '';
  if (closed) await rp.notifyAdmins('Stripe dispute closed', 'The dispute on ' + where + ' (' + amount + ') is closed: ' + String(d.status || '').slice(0, 30) + '.', link, SLUG);
  else await rp.notifyAdmins('Stripe dispute opened', 'A customer disputed ' + where + ' (' + amount + ', reason: ' + String(d.reason || 'none').slice(0, 40) + '). Respond in your Stripe dashboard before the deadline.', link, SLUG);
}

// A Radar review (review.opened / review.closed): RP Shop puts the order On hold, or back once approved (RP Shop
// 0.29.0). The review names its intent (or only its charge); both carry the order in their metadata.
async function onReview(rp, mode, ev, closed) {
  if (!/^prv_[A-Za-z0-9]{6,80}$/.test(String(ev.id || ''))) return;
  // Read fresh from Stripe (a retried event can carry an older state): its intent, charge and reasons.
  const got = await api.request(rp, 'GET', 'reviews/' + ev.id, {}, { mode });
  if (!got.ok && !notOurs(got)) throw new Error('review not readable');
  if (!got.ok) return;
  const rv = got.data || {};
  // The event says closed but the review is open again (or the reverse, a late event): Stripe's word wins.
  closed = rv.open === false;
  if (String(rv.id || '') !== String(ev.id)) return;
  // Charges carry their intent's metadata (order id and key) too.
  const pid = intents.PI_RE.test(String(rv.payment_intent || '')) ? String(rv.payment_intent) : '';
  const r = pid ? await api.request(rp, 'GET', 'payment_intents/' + pid, {}, { mode })
    : intents.CH_RE.test(String(rv.charge || '')) ? await api.request(rp, 'GET', 'charges/' + rv.charge, {}, { mode }) : null;
  if (!r) return;
  if (!r.ok && !notOurs(r)) throw new Error('payment not readable');
  // Not in this account or mode (404): nothing of this store's to change.
  if (!r.ok) return;
  const src = r.data;
  const order = await orderOf(rp, src);
  if (!order) return;
  const chId = intents.CH_RE.test(String(rv.charge || '')) ? String(rv.charge) : intents.chargeId(src);
  await rp.doAction('rpshop_payment_review', {
    gateway: order.s('_payment_method'),
    order_id: order.id,
    order_key: order.s('_order_key'),
    transaction_id: chId,
    payment_intent: pid || String(src.payment_intent || ''),
    review_id: String(rv.id),
    status: closed ? 'closed' : 'opened',
    reason: String(rv.reason || '').slice(0, 40),
    closed_reason: closed ? String(rv.closed_reason || '').slice(0, 40) : '',
  });
}

async function handle(rp, req) {
  const body = typeof req.body === 'string' ? req.body : '';
  if (!body || body.length > MAX_BODY) return text(400, 'Bad request');
  const c = await settings.load(rp);
  const sig = header(req, 'stripe-signature');
  const mode = await verify(rp, c, body, sig);
  const health = require('./health.js');
  if (!mode) {
    const rl = await rp.rateLimit('rpshop-stripe-webhook-bad:' + String((rp.request() || {}).ip || 'unknown'), 30, 600);
    if (rl && rl.allowed === false) return text(429, 'Too many requests');
    await rp.log('Stripe webhook refused: signature missing, wrong or too old', 'warning');
    // Counted for the webhook status only when it looks like Stripe's (a Stripe-Signature header): stray posts don't.
    if (sig) {
      const t = Number((/(?:^|,)\s*t=(\d{9,11})/.exec(sig) || [])[1]);
      await health.record(rp, c.mode, false, t && Math.abs(Date.now() / 1000 - t) > TOLERANCE ? 'timestamp' : 'signature');
    }
    return text(400, 'Bad signature');
  }
  let ev;
  try { ev = JSON.parse(body); } catch (e) { await health.record(rp, mode, false, 'unreadable'); return text(400, 'Bad request'); }
  const obj = ev && ev.data && ev.data.object;
  if (!obj || typeof obj !== 'object' || typeof ev.type !== 'string') { await health.record(rp, mode, false, 'unreadable'); return text(400, 'Bad request'); }
  if (!!ev.livemode !== (mode === 'live')) { await health.record(rp, mode, false, 'mode'); return text(400, 'Wrong mode'); }
  // 29 days: under the core cache's 30-day limit; it keeps nothing longer (a longer ttl was refused without an error before 0.7.1).
  try {
    await rp.cache.set('webhook-last', { at: Math.floor(Date.now() / 1000), type: ev.type.slice(0, 60), mode }, { group: GROUP, ttl: 29 * 86400 });
  } catch (e) { /* status tool only */ }
  try {
    await dispatch(rp, mode, ev, {});
  } catch (e) {
    await rp.log('Stripe webhook ' + ev.type.slice(0, 60) + ' not handled yet: ' + String((e && e.message) || e).slice(0, 150), 'warning');
    await health.record(rp, mode, false, 'handler');
    return text(500, 'Try again');
  }
  await health.record(rp, mode, true);
  return text(200, 'OK');
}

// One event, from the webhook or fetched again from Stripe (events.js: o.replay). Throws when it should be retried.
// o.replay: an event Stripe failed to deliver, listed with the secret key; it may belong to another site on the same
// account, so no admin notice for payments that are not this store's.
async function dispatch(rp, mode, ev, o) {
  const obj = ev.data.object;
  switch (ev.type) {
      case 'payment_intent.succeeded':
      case 'payment_intent.amount_capturable_updated':
      case 'payment_intent.processing':
      case 'payment_intent.payment_failed':
      case 'payment_intent.requires_action':
        // requires_action: vouchers and bank transfers to pay later (the order waits On hold); others are ignored.
        await onIntent(rp, mode, obj, ev.type);
        break;
      case 'charge.captured':
        await onCaptured(rp, mode, obj);
        break;
      case 'payment_intent.canceled': {
        // A held payment cancelled in Stripe or expired (7 days): the order can no longer be captured.
        const order = await orderOf(rp, obj);
        if (!order || obj.id !== order.s('_stripe_intent_id')) break;
        if (order.status === 'wc-phauthorized' || order.s('_stripe_charge_captured') === 'no') {
          await rp.notifyAdmins('Stripe hold ended', 'The held card payment of order #' + order.id + ' was cancelled or expired in Stripe. It can no longer be captured: ask the customer to pay again, or cancel the order.', rp.adminUrl('page?page=rp-shop-orders&order=' + order.id), SLUG);
          break;
        }
        // Cancelled by this plugin before a new try (marked in settlePrevious): nothing to report.
        let ours = null;
        try { ours = await rp.cache.get('abandoned:' + String(obj.id || ''), GROUP); } catch (e) { ours = null; }
        if (ours) break;
        // An unpaid voucher or bank transfer expired: RP Shop fails the order if it was still waiting for it.
        await onIntent(rp, mode, obj, ev.type);
        break;
      }
      case 'charge.refunded':
      case 'charge.refund.updated':
      // Since API 2024-10-28 Stripe also sends refund.updated / refund.failed for card refunds (a refund object, like
      // charge.refund.updated); both may arrive for one refund: RP Shop and emails.js dedupe per id.
      case 'refund.updated':
      case 'refund.failed':
        if (ev.type === 'charge.refunded') await onRefund(rp, mode, obj);
        else if (intents.CH_RE.test(String(obj.charge || ''))) {
          // A refund object: its charge carries the order.
          const r = await api.request(rp, 'GET', 'charges/' + obj.charge, {}, { mode });
          // A charge Stripe doesn't know (another account or mode) is not ours; any other failure (no answer, 429, 401)
          // answers 500 so Stripe sends the event again.
          if (!r.ok && !notOurs(r)) throw new Error('charge not readable');
          if (r.ok) await onRefund(rp, mode, r.data);
        }
        break;
      case 'charge.dispute.created':
      case 'charge.dispute.closed':
        await onDispute(rp, mode, obj, ev.type === 'charge.dispute.closed', !!(o && o.replay));
        break;
      case 'review.opened':
      case 'review.closed':
        await onReview(rp, mode, obj, ev.type === 'review.closed');
        break;
      default:
        break;
  }
}

function register(rp) {
  // Server to server: no visitor cookies, trust comes from the signature only.
  rp.registerPage(PATH, (req) => handle(rp, req), ['POST'], { csrf: false });
}

module.exports = { register, dispatch, PATH };
