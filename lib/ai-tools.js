// Read-only AI tools for the store's agents (the old plugin's "abilities": balance, charges, a payment, disputes,
// payouts, balance transactions). Current mode's Stripe account only. Answers carry IDs, amounts, statuses, dates and
// order numbers: no customer names, emails, addresses or card numbers (at most the card brand and last 4 digits).
const settings = require('./settings.js');
const api = require('./stripe-api.js');
const money = require('./money.js');
const orders = require('./orders.js');

const ID = {
  charge: /^(ch|py)_[A-Za-z0-9]{6,80}$/,
  intent: /^pi_[A-Za-z0-9]{6,80}$/,
  dispute: /^(dp|du)_[A-Za-z0-9]{6,80}$/,
  payout: /^po_[A-Za-z0-9]{6,80}$/,
};
const iso = (s) => (Number.isFinite(Number(s)) && Number(s) > 0 ? new Date(Number(s) * 1000).toISOString() : null);
// Refunds, fees and payouts come negative in balance transactions; fromStripe takes only amounts of 0 or more.
const amt = (minor, cur) => {
  const n = Number(minor);
  if (!Number.isInteger(n)) return null;
  return ((n < 0 ? '-' : '') + money.fromStripe(Math.abs(n), cur) + ' ' + String(cur || '').toUpperCase()).trim();
};
const limitOf = (a) => Math.min(50, Math.max(1, parseInt((a && a.limit) || 10, 10) || 10));
const orderOf = (o) => (o && o.metadata && /^\d{1,10}$/.test(String(o.metadata.order_id || '')) ? Number(o.metadata.order_id) : null);

function charge(c) {
  const card = c.payment_method_details && c.payment_method_details.card;
  return {
    id: c.id, payment: typeof c.payment_intent === 'string' ? c.payment_intent : null, order: orderOf(c),
    amount: amt(c.amount, c.currency), refunded: amt(c.amount_refunded || 0, c.currency), status: c.status,
    captured: !!c.captured, disputed: !!c.disputed, method: c.payment_method_details ? String(c.payment_method_details.type || '') : '',
    card: card ? String(card.brand || '') + ' ' + String(card.last4 || '') : null, created: iso(c.created),
    failure: c.failure_message ? String(c.failure_message).slice(0, 200) : null,
  };
}
const dispute = (d) => ({ id: d.id, charge: typeof d.charge === 'string' ? d.charge : null, amount: amt(d.amount, d.currency), status: d.status, reason: d.reason, respond_by: iso(d.evidence_details && d.evidence_details.due_by), created: iso(d.created) });
const payout = (p) => ({ id: p.id, amount: amt(p.amount, p.currency), status: p.status, arrives: iso(p.arrival_date), method: p.method, created: iso(p.created) });
const txn = (t) => ({ id: t.id, type: t.type, amount: amt(t.amount, t.currency), fee: amt(t.fee || 0, t.currency), net: amt(t.net || 0, t.currency), source: typeof t.source === 'string' ? t.source : null, available_on: iso(t.available_on), created: iso(t.created) });

async function call(rp, path, params) {
  const c = await settings.load(rp);
  if (!c.ready) return { error: 'Stripe is not set up (no keys for ' + c.mode + ' mode).' };
  const r = await api.request(rp, 'GET', path, params || {});
  return r.ok ? { mode: c.mode, data: r.data } : { error: 'Stripe answered: ' + (r.error.message || r.error.code || 'an error') };
}

function register(rp) {
  const tool = (name, description, properties, cb) => rp.registerAiTool(name, { description, risk: 'read', ability: 'site', inputSchema: { type: 'object', properties: properties || {}, additionalProperties: false } }, (a) => cb(a || {}));
  const LIMIT = { limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many, newest first (default 10)' } };

  tool('balance', 'Stripe balance of the store: available and pending amounts per currency (current mode).', {}, async () => {
    const r = await call(rp, 'balance');
    if (r.error) return r;
    const list = (x) => (Array.isArray(x) ? x : []).map((b) => amt(b.amount, b.currency));
    return { mode: r.mode, available: list(r.data.available), pending: list(r.data.pending) };
  });

  tool('list_charges', 'Recent Stripe charges (payments) with order number, amount, refunded amount, status, method and card brand / last 4. Optional: only one order\'s.', Object.assign({ order_id: { type: 'integer', minimum: 1, description: 'Only this order\'s charges' } }, LIMIT), async (a) => {
    const params = { limit: limitOf(a) };
    if (a.order_id !== undefined) {
      if (!Number.isInteger(a.order_id) || a.order_id <= 0) return { error: 'order_id must be a whole number.' };
      const o = await orders.get(rp, a.order_id);
      if (!orders.ours(o) || !ID.intent.test(o.s('_stripe_intent_id'))) return { error: 'Order #' + a.order_id + ' has no Stripe payment.' };
      params.payment_intent = o.s('_stripe_intent_id');
    }
    const r = await call(rp, 'charges', params);
    return r.error ? r : { mode: r.mode, charges: (r.data.data || []).map(charge), more: !!r.data.has_more };
  });

  tool('get_payment', 'One Stripe payment by its ID (pi_, ch_ or py_) or by order number: status, amounts, captured, refunds, disputes.', {
    id: { type: 'string', maxLength: 90, description: 'pi_..., ch_... or py_...' },
    order_id: { type: 'integer', minimum: 1 },
  }, async (a) => {
    let id = String(a.id || '');
    if (!id && Number.isInteger(a.order_id)) {
      const o = await orders.get(rp, a.order_id);
      id = orders.ours(o) ? o.s('_stripe_intent_id') : '';
      if (!id) return { error: 'Order #' + a.order_id + ' has no Stripe payment.' };
    }
    if (ID.intent.test(id)) {
      const r = await call(rp, 'payment_intents/' + id, { expand: ['latest_charge'] });
      if (r.error) return r;
      const pi = r.data;
      return { mode: r.mode, id: pi.id, order: orderOf(pi), status: pi.status, amount: amt(pi.amount, pi.currency), received: amt(pi.amount_received || 0, pi.currency), capture: pi.capture_method, created: iso(pi.created), charge: pi.latest_charge && typeof pi.latest_charge === 'object' ? charge(pi.latest_charge) : null, last_error: pi.last_payment_error ? String(pi.last_payment_error.message || '').slice(0, 200) : null };
    }
    if (ID.charge.test(id)) {
      const r = await call(rp, 'charges/' + id);
      return r.error ? r : Object.assign({ mode: r.mode }, charge(r.data));
    }
    return { error: 'Give a Stripe payment ID (pi_, ch_ or py_) or an order number.' };
  });

  tool('list_disputes', 'Stripe disputes (chargebacks): amount, status, reason, the date to respond by, and the charge.', Object.assign({ id: { type: 'string', maxLength: 90, description: 'One dispute (dp_... or du_...)' } }, LIMIT), async (a) => {
    if (a.id) {
      if (!ID.dispute.test(String(a.id))) return { error: 'Not a dispute ID.' };
      const r = await call(rp, 'disputes/' + a.id);
      return r.error ? r : Object.assign({ mode: r.mode }, dispute(r.data));
    }
    const r = await call(rp, 'disputes', { limit: limitOf(a) });
    return r.error ? r : { mode: r.mode, disputes: (r.data.data || []).map(dispute), more: !!r.data.has_more };
  });

  tool('list_payouts', 'Stripe payouts to the store\'s bank: amount, status, arrival date.', Object.assign({ id: { type: 'string', maxLength: 90, description: 'One payout (po_...)' } }, LIMIT), async (a) => {
    if (a.id) {
      if (!ID.payout.test(String(a.id))) return { error: 'Not a payout ID.' };
      const r = await call(rp, 'payouts/' + a.id);
      return r.error ? r : Object.assign({ mode: r.mode }, payout(r.data));
    }
    const r = await call(rp, 'payouts', { limit: limitOf(a) });
    return r.error ? r : { mode: r.mode, payouts: (r.data.data || []).map(payout), more: !!r.data.has_more };
  });

  tool('list_balance_transactions', 'Stripe balance transactions (payments, refunds, fees, payouts) with amount, fee and net.', Object.assign({ payout_id: { type: 'string', maxLength: 90, description: 'Only those in this payout (po_...)' } }, LIMIT), async (a) => {
    const params = { limit: limitOf(a) };
    if (a.payout_id) {
      if (!ID.payout.test(String(a.payout_id))) return { error: 'Not a payout ID.' };
      params.payout = String(a.payout_id);
    }
    const r = await call(rp, 'balance_transactions', params);
    return r.error ? r : { mode: r.mode, transactions: (r.data.data || []).map(txn), more: !!r.data.has_more };
  });

  // As the old plugin's get_account_summary ability: the account's state and the store's webhook health (0.5.0).
  tool('account_summary', 'Stripe account summary: country, currency, whether payments and payouts are on, account details Stripe asks for, and how the store\'s webhooks are doing.', {}, async () => {
    const c = await settings.load(rp);
    if (!c.ready) return { error: 'Stripe is not set up (no keys for ' + c.mode + ' mode).' };
    const health = require('./health.js');
    const a = await health.account(rp, true);
    if (!a || a.error) return { error: 'Stripe answered: ' + ((a && a.error) || 'not readable') };
    return {
      mode: c.mode, account: a.id, country: a.country, currency: a.currency, payments_on: a.charges_enabled, payouts_on: a.payouts_enabled,
      details_due: a.currently_due, details_overdue: a.past_due, details_later: a.eventually_due, due_by: iso(a.deadline), paused_reason: a.disabled_reason || null,
      summary: health.accountLine(a), webhooks: await health.statusMessage(rp, c.mode), stripe_unreachable_recently: await health.inOutage(rp),
    };
  });
}

module.exports = { register };
