// Express buttons on product, cart and checkout pages (0.4.0; needs RP Shop 0.28.0 filters rpshop_express_quote /
// rpshop_express_order). RP Shop works out prices, shipping and tax and makes the order; this file only asks it and
// converts amounts to Stripe's units. Both routes are JSON POSTs from assets/express.js on this site.
//  POST /rpshop-stripe/express/quote {where, items [{id, qty}], address {country, state, postal_code, city},
//    shipping_method} -> {amount, currency, lines [{name, amount}], rates [{id, displayName, amount}], rate, total,
//    terms_url, guest_ok, countries} | {error}
//  POST /rpshop-stripe/express/pay {where, items, shipping_method, total, confirmation_token, attempt, cart,
//    customer {email, phone, name, address {line1, line2, city, state, postal_code, country}}} -> as /rpshop-stripe/pay
// No nonce: product and cart pages are page-cached and shared, so a nonce would be stale or shared. Cross-site posts
// are refused by Sec-Fetch-Site / Origin (as RP Shop's checkout), and RP Shop's checkout rate limits apply.
const settings = require('./settings.js');
const money = require('./money.js');
const payRoute = require('./pay-route.js');
const orders = require('./orders.js');
const api = require('./stripe-api.js');

const QUOTE_PATH = '/rpshop-stripe/express/quote';
const PAY_PATH = '/rpshop-stripe/express/pay';
const WHERE = ['product', 'cart', 'checkout'];
const GATEWAY = 'stripe';
const { json, SAY } = payRoute;
const ip = (rp) => String((rp.request() || {}).ip || 'unknown');
const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');

// Same rule as RP Shop's checkout: Sec-Fetch-Site decides when the browser sends it; else Origin must be this site.
function foreign(rp, req) {
  const h = req.headers || {};
  const site = String((home(rp).match(/^https?:\/\/[^/]+/i) || [''])[0]).toLowerCase();
  const origin = String(h.origin || h.Origin || '').toLowerCase();
  const fetchSite = String(h['sec-fetch-site'] || h['Sec-Fetch-Site'] || '').toLowerCase();
  if (fetchSite) return fetchSite === 'cross-site';
  // A JSON fetch always sends Origin; none at all is refused too.
  return !site || !origin || origin === 'null' || origin !== site;
}

// Store minor units -> the decimal text RP Shop writes as the order total (util.centsToDecimal), so the button shows
// exactly what intents.js later charges (money.toStripe of _order_total).
function decimalText(n, d) {
  const s = String(Math.abs(Math.round(Number(n) || 0))).padStart(d + 1, '0');
  return d > 0 ? s.slice(0, -d) + '.' + s.slice(-d) : s;
}
const toStripe = (n, d, currency) => money.toStripe(decimalText(n, d), currency);

function items(p) {
  const list = Array.isArray(p.items) ? p.items.slice(0, 50) : [];
  return list.map((it) => ({ id: parseInt(it && it.id, 10), qty: parseInt(it && it.qty, 10) }))
    .filter((it) => it.id > 0 && it.id < 1e10 && it.qty > 0 && it.qty < 1000);
}

const text = (v, max) => String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

// Is express on, ready and turned on for this kind of page?
async function open(rp, p) {
  const c = await settings.load(rp);
  const where = String(p.where || '');
  if (!c.enabled || !c.ready || !c.express.on || !WHERE.includes(where) || !c.express.where[where]) return null;
  return c;
}

async function ask(rp, name, data) {
  try {
    const r = await rp.applyFilters(name, null, data);
    return r && typeof r === 'object' ? r : null;
  } catch (e) {
    await rp.log('express: ' + name + ' failed: ' + String((e && e.message) || e).slice(0, 200), 'error');
    return null;
  }
}

async function quote(rp, req) {
  if (foreign(rp, req)) return json(403, { error: SAY.expired });
  const rl = await rp.rateLimit('rpshop-stripe-xquote:' + ip(rp), 120, 600);
  if (rl && rl.allowed === false) return json(429, { error: SAY.busy });
  const p = payRoute.body(req);
  if (!(await open(rp, p))) return json(404, { error: SAY.closed });
  const a = p.address && typeof p.address === 'object' ? p.address : {};
  const q = await ask(rp, 'rpshop_express_quote', {
    gateway: GATEWAY,
    items: items(p),
    address: { country: text(a.country, 2), state: text(a.state, 100), postcode: text(a.postal_code, 20), city: text(a.city, 100) },
    shipping_method: text(p.shipping_method, 60),
  });
  // RP Shop older than 0.28.0 answers nothing: the buttons stay hidden.
  if (!q) return json(503, { error: SAY.closed });
  if (!q.ok) return json(422, { error: text(q.error, 200) || SAY.failed });
  const cur = String(q.currency || '').toLowerCase();
  const d = Math.min(4, Math.max(0, parseInt(q.decimals, 10) || 0));
  const amount = toStripe(q.total, d, cur);
  if (!Number.isInteger(amount) || amount <= 0) return json(422, { error: 'This can\'t be paid with an express button. Please use the checkout.' });
  const rates = (Array.isArray(q.shipping_options) ? q.shipping_options : []).slice(0, 20).map((o) => ({ id: text(o.id, 60), displayName: text(o.label, 60) || 'Shipping', amount: toStripe(o.amount, d, cur) }))
    .filter((r) => r.id && Number.isInteger(r.amount) && r.amount >= 0);
  const lines = (Array.isArray(q.lines) ? q.lines : []).slice(0, 50).map((l) => ({ name: text(l.label, 100), amount: toStripe(l.amount, d, cur) }));
  const chosen = rates.find((r) => r.id === q.shipping) || null;
  // Wallets pre-select the first rate: the one the amount includes goes first.
  if (chosen) rates.sort((a, b) => (b.id === chosen.id) - (a.id === chosen.id));
  // Wallets show the lines as a breakdown; they must add up to the amount, else only the total is shown.
  const sum = lines.reduce((t, l) => t + (Number.isInteger(l.amount) ? l.amount : NaN), 0) + (chosen ? chosen.amount : 0);
  return json(200, {
    amount,
    currency: cur,
    lines: sum === amount ? lines : [],
    rates,
    rate: chosen ? chosen.id : '',
    // What the order must cost (store units), sent back with the payment: a price change in between is refused.
    total: Number(q.total),
    terms_url: /^https?:\/\//.test(String(q.terms_url || '')) ? String(q.terms_url) : '',
    guest_ok: q.guest_ok === true,
    countries: (Array.isArray(q.countries) ? q.countries : []).filter((x) => /^[A-Z]{2}$/.test(String(x))).slice(0, 300),
  });
}

// Refused before any order exists: order false tells the script the shopper may simply try again. Every other
// answer (an order may exist) stops the express buttons and points to that order's payment page.
const before = (status, error, extra) => json(status, Object.assign({ error, order: false }, extra || {}));

async function pay(rp, req) {
  if (foreign(rp, req)) return before(403, SAY.expired);
  const rl = await rp.rateLimit('rpshop-stripe-pay:' + ip(rp), 30, 600);
  if (rl && rl.allowed === false) return before(429, SAY.busy);
  const p = payRoute.body(req);
  if (!(await open(rp, p))) return before(404, SAY.closed);
  // Checked before an order is made: no orders for requests that can't pay.
  if (!payRoute.CTOKEN_RE.test(String(p.confirmation_token || '')) || !payRoute.ATTEMPT_RE.test(String(p.attempt || ''))) return before(400, SAY.failed);
  // A visitor blocked for repeated declines gets no new orders either (order 0: the per-visitor block only).
  if (await payRoute.declineBlocked(rp, 0)) return before(429, SAY.busy);
  const c = await settings.load(rp);
  // Only a real, unused token of this mode makes an order (no pending orders from made-up requests).
  const tok = await api.request(rp, 'GET', 'confirmation_tokens/' + String(p.confirmation_token), {});
  if (!tok.ok) return before(api.unknown(tok) ? 502 : 400, api.unknown(tok) ? SAY.closed : SAY.failed);
  const t = tok.data || {};
  if (t.payment_intent || t.setup_intent || !!t.livemode !== (c.mode === 'live') || (Number(t.expires_at) && Number(t.expires_at) * 1000 < Date.now())) return before(400, SAY.failed);
  const cu = p.customer && typeof p.customer === 'object' ? p.customer : {};
  const ad = cu.address && typeof cu.address === 'object' ? cu.address : {};
  // Wallets give one name: the first word is the first name, the rest the last name.
  const name = text(cu.name, 160).split(/\s+/).filter(Boolean);
  const made = await ask(rp, 'rpshop_express_order', {
    gateway: GATEWAY,
    items: items(p),
    customer: {
      email: text(cu.email, 190), phone: text(cu.phone, 25),
      first_name: (name[0] || '').slice(0, 80), last_name: name.slice(1).join(' ').slice(0, 80),
      address_1: text(ad.line1, 150), address_2: text(ad.line2, 150), city: text(ad.city, 100),
      state: text(ad.state, 100), postcode: text(ad.postal_code, 20), country: text(ad.country, 2).toUpperCase(),
    },
    shipping_method: text(p.shipping_method, 60),
    expected_total: Number.isInteger(Number(p.total)) ? Number(p.total) : -1,
    cart: p.cart === true,
  });
  // RP Shop answers {ok: false} only before it makes an order.
  if (!made) return before(503, SAY.closed);
  if (!made.ok) return before(422, text(made.error, 200) || SAY.failed, { field: text(made.field, 40) });
  const orderId = Number(made.order_id);
  const key = String(made.order_key || '');
  // The order must be the one made for this request (another plugin could change the filter's answer): this gateway,
  // made by the checkout, this visitor's account (or a guest's), the total the wallet showed (p.total, the request's
  // own figure in store units, written as RP Shop writes order totals).
  const order = await orders.withKey(rp, orderId, key);
  const uid = Number((((rp.context() || {}).user) || {}).id) || 0;
  const d = Math.min(4, Math.max(0, parseInt(made.decimals, 10) || 0));
  const shown = Number.isInteger(Number(p.total)) && Number(p.total) > 0 ? decimalText(Number(p.total), d) : '';
  if (!order || order.s('_payment_method') !== GATEWAY || order.s('_created_via') !== 'checkout' || Number(order.s('_customer_user')) !== uid || !shown || order.s('_order_total') !== shown || order.s('_order_currency').toUpperCase() !== String(made.currency || '').toUpperCase() || order.status !== 'wc-pending') {
    await rp.log('express: order #' + orderId + ' from rpshop_express_order does not match the request; not paid', 'error');
    return json(409, { error: SAY.failed });
  }
  // Paid like the order-pay page does. Anything but a finished payment sends the shopper to this order's own payment
  // page (never a new order: an unclear answer or an open 3D Secure step is settled there, no second charge).
  const payUrl = home(rp) + 'checkout/order-pay/' + orderId + '/?key=' + encodeURIComponent(key);
  const res = await payRoute.payOrder(rp, { order_id: orderId, key, confirmation_token: String(p.confirmation_token), attempt: String(p.attempt), save: false });
  let b = {};
  try { b = JSON.parse(res.body); } catch (e) { b = {}; }
  if (b && b.redirect) return res;
  b.pay_url = payUrl;
  return json(res.status, b);
}

function register(rp) {
  rp.registerPage(QUOTE_PATH, (req) => quote(rp, req), ['POST']);
  rp.registerPage(PAY_PATH, (req) => pay(rp, req), ['POST']);
}

module.exports = { register, QUOTE_PATH, PAY_PATH, WHERE };
