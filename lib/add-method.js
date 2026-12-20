// "Add a payment method" in My account (RP Shop 0.30.0 filter rpshop_add_method_form), as WooCommerce Stripe Gateway's
// add_payment_method / create_and_confirm_setup_intent: Stripe's Payment Element in setup mode makes a confirmation
// token in the browser; POST /rpshop-stripe/setup creates and confirms a SetupIntent for the signed-in customer's own
// Stripe customer (made if missing). Next actions (3D Secure, a bank page) are handled by Stripe.js, then the customer
// comes back to My account › Payment methods. No card data on this site.
const settings = require('./settings.js');
const customer = require('./customer.js');
const cards = require('./saved-cards.js');
const api = require('./stripe-api.js');

const SETUP_PATH = '/rpshop-stripe/setup';
const CTOKEN_RE = /^ctoken_[A-Za-z0-9]{6,80}$/;
const SETI_OK = ['succeeded', 'processing'];
const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
const me = (rp) => Number((((rp.context() || {}).user) || {}).id) || 0;
const nonceName = (uid) => 'rpshop-stripe-setup-' + uid;
const json = (status, body) => ({ status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });

// Stripe.js takes a language, plus a region only for these few; others get the language alone.
function stripeLocale(raw) {
  const l = String(raw || '').replace('_', '-');
  if (['en-GB', 'fr-CA', 'pt-BR', 'zh-HK', 'zh-TW'].includes(l.slice(0, 5))) return l.slice(0, 5);
  if (/^es-(MX|AR|CO|CL|PE|VE|UY|EC|GT|CR|DO|PR|BO|PY|SV|HN|NI|PA)$/.test(l.slice(0, 5))) return 'es-419';
  const m = /^([a-z]{2,3})(?:-|$)/.exec(l);
  return m ? m[1] : 'auto';
}

async function form(rp, data) {
  const c = await settings.load(rp);
  const uid = me(rp);
  if (!c.enabled || !c.ready || !c.saved_cards || !uid || uid !== Number(data.user_id)) return null;
  const currency = String(data.currency || '').toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) return null;
  const e = rp.esc;
  const cfg = {
    pk: c.publishable,
    currency,
    layout: c.layout,
    setup_url: home(rp) + SETUP_PATH.slice(1),
    nonce: await rp.createNonce(nonceName(uid)),
    return_url: home(rp) + 'my-account/?view=card',
    locale: stripeLocale(((rp.context() || {}).site || {}).language),
  };
  return '<form class="rpss-add rpss-form" method="post" action="#" novalidate data-rpss-add="' + e(JSON.stringify(cfg)) + '">' +
    (c.test ? '<p class="rps-notice rpss-test">' + e('Test mode: use a Stripe test card. Nothing is charged.') + '</p>' : '') +
    '<div class="rpss-element"><p class="rpss-loading" aria-live="polite">' + e('Loading the secure form...') + '</p><div class="rpss-mount"></div></div>' +
    '<p class="rpss-status rps-error" role="alert" hidden></p>' +
    '<noscript><p class="rps-error">' + e('Adding a payment method needs JavaScript.') + '</p></noscript>' +
    '<button type="submit" class="rps-submit rpss-submit" disabled>' + e('Save payment method') + '</button>' +
    '<p class="rps-help">' + e('Saved with Stripe for your next orders. Nothing is charged now.') + '</p></form>';
}

// The submitted JSON (what the core parsed, or the raw body, at most 20 KB).
function body(req) {
  if (req.post && typeof req.post === 'object' && !Array.isArray(req.post) && Object.keys(req.post).length) return req.post;
  if (typeof req.body === 'string' && req.body.length < 20000) {
    try { const b = JSON.parse(req.body); if (b && typeof b === 'object' && !Array.isArray(b)) return b; } catch (e) { /* not JSON */ }
  }
  return {};
}

async function setup(rp, req) {
  const uid = me(rp);
  if (!uid) return json(401, { error: 'Please sign in again.' });
  const p = body(req);
  // Card testing: per visitor address too (accounts are cheap to make), and the pay route's decline block.
  const ipNow = String((rp.request() || {}).ip || 'unknown');
  const byIp = await rp.rateLimit('rpshop-stripe-setup-ip:' + ipNow, 10, 3600);
  if (byIp && byIp.allowed === false) return json(429, { error: 'Too many attempts. Please try again in an hour.' });
  if (!(await rp.verifyNonce(String(p.nonce || ''), nonceName(uid)))) return json(403, { error: 'This page has expired. Please reload it and try again.' });
  const pay = require('./pay-route.js');
  if (await pay.declineBlocked(rp, 'setup-' + uid)) return json(429, { error: 'Too many declined attempts. Please try again later.' });
  // As WooCommerce's limit: not again within 20 seconds of a method added (a decline or typo can be retried at once).
  let recent = null;
  try { recent = await rp.cache.get('setup-recent:' + uid, 'rpshop-stripe'); } catch (e) { recent = null; }
  if (recent) return json(429, { error: 'You cannot add a new payment method so soon after the previous one. Please wait a moment.' });
  const b = await rp.rateLimit('rpshop-stripe-setup:' + uid, 10, 3600);
  if (b && b.allowed === false) return json(429, { error: 'Too many attempts. Please try again in an hour.' });
  const c = await settings.load(rp);
  if (!c.enabled || !c.ready || !c.saved_cards) return json(503, { error: 'Payment methods can\'t be added right now.' });
  if (!CTOKEN_RE.test(String(p.confirmation_token || ''))) return json(400, { error: 'The payment method could not be added. Please try again.' });
  let cus = '';
  try {
    const u = ((rp.context() || {}).user) || {};
    cus = await customer.forUser(rp, c.mode, uid, true, { name: String(u.display_name || u.name || '').slice(0, 100), email: String(u.email || '').slice(0, 190) });
  } catch (e) {
    return json(502, { error: 'We could not reach the payment processor. Please try again.' });
  }
  if (!cus) return json(502, { error: 'The payment method could not be added. Please try again.' });
  const r = await api.request(rp, 'POST', 'setup_intents', {
    customer: cus,
    confirm: true,
    confirmation_token: String(p.confirmation_token),
    usage: 'off_session',
    // The methods the Stripe dashboard turns on that can be saved (Stripe picks those that fit).
    automatic_payment_methods: { enabled: true },
    return_url: home(rp) + 'my-account/?view=card',
    use_stripe_sdk: true,
    metadata: { user_id: String(uid), rpshop_origin: 'my-account' },
  }, { idempotencyKey: 'rpshop-stripe-seti-' + uid + '-' + String(p.confirmation_token).slice(-24) });
  if (!r.ok) {
    if (api.unknown(r)) return json(502, { error: 'We could not reach the payment processor. Please check My account in a minute before trying again.' });
    if (r.error.type === 'card_error') await pay.countDecline(rp, 'setup-' + uid);
    return json(402, { error: r.error.type === 'card_error' ? r.error.message || 'The card was declined.' : 'The payment method could not be added. Please try another one.' });
  }
  await cards.forget(rp, c.mode, cus);
  const si = r.data || {};
  // The SetupIntent must be this customer's (never trust an answer for another).
  if (si.customer !== cus) return json(502, { error: 'The payment method could not be added. Please try again.' });
  const mark = async () => { try { await rp.cache.set('setup-recent:' + uid, 1, { group: 'rpshop-stripe', ttl: 20 }); } catch (e) { /* no pause */ } };
  // Paused only once a method is really added (a failed 3D Secure can be retried at once).
  if (si.status === 'requires_action') return json(200, { action: 'next', client_secret: String(si.client_secret || '') });
  if (SETI_OK.includes(si.status)) { await mark(); return json(200, { redirect: home(rp) + 'my-account/?view=card&rps_added=1' }); }
  await pay.countDecline(rp, 'setup-' + uid);
  return json(402, { error: (si.last_setup_error && si.last_setup_error.message) || 'The payment method could not be added. Please try another one.' });
}

function register(rp) {
  rp.addFilter('rpshop_add_method_form', async (list, data) => {
    if ((rp.context() || {}).fired_by !== 'rp-shop' || !data) return list;
    const html = await form(rp, data);
    return html ? [].concat(Array.isArray(list) ? list : [], { gateway: 'stripe', html }) : list;
  }, 10, 2);
  // Same-site fetch from My account (the core's CSRF rule applies, plus the user's nonce).
  rp.registerPage(SETUP_PATH, (req) => setup(rp, req), ['POST']);
  rp.addAction('rp_enqueue_scripts', async () => {
    const req = rp.request() || {};
    const g = req.get || {};
    if (!/^\/my-account\/?$/.test(String(req.path || '')) || g.view !== 'card' || String(g.add) !== '1' || !me(rp)) return;
    const c = await settings.load(rp);
    if (!c.enabled || !c.ready || !c.saved_cards) return;
    const { STRIPE_JS, STRIPE_JS_OPTS } = require('./express-assets.js');
    rp.enqueueScript('rpshop-stripe-js', STRIPE_JS, STRIPE_JS_OPTS);
    rp.enqueueScript('rpshop-stripe-add', 'assets/add-method.js', { deps: ['rpshop-stripe-js'], strategy: 'defer', footer: false });
    rp.enqueueStyle('rpshop-stripe-pay', 'assets/pay.css');
  });
}

module.exports = { register, SETUP_PATH };
