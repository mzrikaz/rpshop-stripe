// The order-pay page: RP Shop asks for the gateway's form (filter rpshop_payment_form); assets/pay.js mounts Stripe's
// Payment Element into it. Card details go from the shopper's browser to Stripe only. Saved cards are listed for the
// signed-in owner of the order (RP Shop's rule: orders placed on /checkout/). Stripe.js loads only on order-pay pages
// of orders paid with this gateway.
const settings = require('./settings.js');
const orders = require('./orders.js');
const money = require('./money.js');
const customer = require('./customer.js');
const cards = require('./saved-cards.js');
const { PAY_PATH, cardsAllowed } = require('./pay-route.js');

const ORDER_PAY = /^\/checkout\/order-pay\/(\d{1,10})\/?$/;
// Stripe requires loading Stripe.js from its own address (no copy, no integrity hash): owner consented 2026-12-19.
const { STRIPE_JS, STRIPE_JS_OPTS } = require('./express-assets.js');

const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');

async function form(rp, payload) {
  const e = rp.esc;
  const c = await settings.load(rp);
  if (!c.enabled || !c.ready) return '';
  const order = await orders.get(rp, payload.order_id);
  if (!order || !orders.ours(order) || !(await rp.safeEqual(order.s('_order_key'), String(payload.order_key || '')))) return '';
  const currency = String(payload.currency || '').toLowerCase();
  const amount = money.toStripe(payload.amount, currency);
  if (!Number.isInteger(amount) || amount <= 0) {
    await rp.log('order #' + order.id + ': Stripe cannot take ' + currency + ' ' + String(payload.amount).slice(0, 20), 'error');
    return '';
  }
  const allowed = cardsAllowed(rp, c, order);
  let saved = [];
  if (allowed) {
    try {
      const cus = await customer.storedId(rp, order.s('_customer_user'));
      // Cards only on the payment page (as before; bank debits and Link are listed in My account).
      saved = cus ? await cards.list(rp, c.mode, cus, { cards: true }) : [];
    } catch (err) { saved = []; }
  }
  const cu = payload.customer || {};
  const data = {
    pk: c.publishable,
    amount,
    currency,
    capture: c.capture ? 'automatic' : 'manual',
    layout: c.layout,
    // Express buttons (wallets the Stripe dashboard turns on); Stripe shows only those this browser can use.
    express: c.express.on ? { type: c.express.type, theme: c.express.theme, height: Math.max(44, c.express.height), business: c.descriptor || '' } : null,
    order_id: order.id,
    key: order.s('_order_key'),
    nonce: await rp.createNonce('rpshop-stripe-pay-' + order.id),
    pay_url: home(rp) + PAY_PATH.slice(1),
    return_to: String(payload.return_url || ''),
    billing: { name: [cu.first_name, cu.last_name].filter(Boolean).join(' ').slice(0, 200), email: String(cu.email || '').slice(0, 190), phone: String(cu.phone || '').slice(0, 40) },
    address: { line1: String(cu.address_1 || '').slice(0, 200), line2: String(cu.address_2 || '').slice(0, 200), city: String(cu.city || '').slice(0, 100), state: String(cu.state || '').slice(0, 100), postal_code: String(cu.postcode || '').slice(0, 20), country: String(cu.country || '').slice(0, 2) },
    locale: String(((rp.context() || {}).site || {}).language || 'auto').slice(0, 10),
  };
  const savedHtml = saved.length
    ? '<fieldset class="rpss-saved"><legend>' + e('Pay with') + '</legend>' +
      saved.map((s, i) => '<label class="rpss-choice"><input type="radio" name="rpss_card" value="' + e(s.id) + '"' + (i === 0 ? ' checked' : '') + '> <span>' + e(s.label) + ' <small>(' + e('expires') + ' ' + e(s.expires) + ')</small></span></label>').join('') +
      '<label class="rpss-choice"><input type="radio" name="rpss_card" value="new"> <span>' + e('Use a new card') + '</span></label></fieldset>'
    : '';
  const saveHtml = allowed ? '<label class="rpss-save"><input type="checkbox" name="rpss_save" value="1"> <span>' + e('Save this card for future purchases') + '</span></label>' : '';
  return '<form class="rps-gateway-form rpss-form" method="post" action="#" novalidate data-rpss="' + e(JSON.stringify(data)) + '">' +
    (c.test ? '<p class="rps-notice rpss-test">' + e('Test mode: use a Stripe test card. No real payment is made.') + '</p>' : '') +
    (c.description ? '<p class="rpss-description">' + e(c.description) + '</p>' : '') +
    // Express buttons: shown by pay.js only when the browser offers at least one wallet.
    (c.express.on ? '<div class="rpss-express" hidden><div class="rpss-express-mount"></div><p class="rpss-or"><span>' + e('or pay another way') + '</span></p></div>' : '') +
    savedHtml +
    '<div class="rpss-new"' + (saved.length ? ' hidden' : '') + '><div class="rpss-element" aria-live="polite"><p class="rpss-loading">' + e('Loading the secure payment form...') + '</p><div class="rpss-mount"></div></div>' + saveHtml + '</div>' +
    '<p class="rpss-status rps-error" role="alert" hidden></p>' +
    '<noscript><p class="rps-error">' + e('Paying here needs JavaScript. Please turn it on, or contact us to pay another way.') + '</p></noscript>' +
    '<button type="submit" class="rps-submit rpss-submit" disabled>' + e('Pay now') + '</button></form>';
}

function register(rp) {
  rp.addFilter('rpshop_payment_form', async (html, payload) => (payload && orders.GATEWAYS.includes(payload.gateway) ? (await form(rp, payload)) || html : html), 10, 2);

  rp.addAction('rp_enqueue_scripts', async () => {
    const m = ORDER_PAY.exec(String((rp.request() || {}).path || ''));
    if (!m) return;
    const c = await settings.load(rp);
    if (!c.enabled || !c.ready) return;
    // Only for orders paid with this gateway (other gateways' payment pages don't load Stripe).
    const order = await orders.get(rp, Number(m[1]));
    if (!orders.ours(order)) return;
    // Same address and place as on product pages (express-assets.js): one cached copy, kept by Turbo.
    rp.enqueueScript('rpshop-stripe-js', STRIPE_JS, STRIPE_JS_OPTS);
    // pay.js sits in the head too (runs once a tab, sets up on every turbo:load) and waits for Stripe.js itself.
    rp.enqueueScript('rpshop-stripe-pay', 'assets/pay.js', { deps: ['rpshop-stripe-js'], strategy: 'defer', footer: false });
    rp.enqueueStyle('rpshop-stripe-pay', 'assets/pay.css');
  });
}

module.exports = { register };
