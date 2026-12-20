// Stripe's fields in RP Shop's Shop › Settings › Payments (filters rpshop_gateway_settings and
// rpshop_gateway_settings_save). Administrators only. Every value is checked before anything is saved; new secret keys
// are tried against Stripe first. Secrets are never sent back: the screen only shows whether one is stored.
// "Set up the webhook" creates the endpoint in Stripe for the current mode and stores its signing secret, removing
// endpoints this site had before (its old WooCommerce address /?wc-api=wc_stripe included), as the old plugin did.
const settings = require('./settings.js');
const api = require('./stripe-api.js');
const { PATH } = require('./webhook.js');

const ID = 'stripe';
const SLUG = 'rpshop-stripe';
const EVENTS = ['payment_intent.succeeded', 'payment_intent.payment_failed', 'payment_intent.amount_capturable_updated', 'payment_intent.processing', 'payment_intent.requires_action', 'payment_intent.canceled', 'charge.captured', 'charge.refunded', 'charge.refund.updated', 'refund.updated', 'refund.failed', 'charge.dispute.created', 'charge.dispute.closed', 'review.opened', 'review.closed'];
const RE = {
  test_publishable_key: /^pk_test_[A-Za-z0-9]{10,250}$/,
  publishable_key: /^pk_live_[A-Za-z0-9]{10,250}$/,
  test_secret_key: /^(sk|rk)_test_[A-Za-z0-9]{10,250}$/,
  secret_key: /^(sk|rk)_live_[A-Za-z0-9]{10,250}$/,
  test_webhook_secret: /^whsec_[A-Za-z0-9+/=_-]{8,200}$/,
  webhook_secret: /^whsec_[A-Za-z0-9+/=_-]{8,200}$/,
};
const CHECKBOXES = ['enabled', 'testmode', 'capture', 'saved_cards', 'express_checkout', 'express_on_product', 'express_on_cart', 'express_on_checkout', 'logging', 'is_short_statement_descriptor_enabled'];
const SELECTS = {
  express_checkout_button_type: ['default', 'buy', 'donate', 'book'],
  express_checkout_button_theme: ['dark', 'light', 'light-outline'],
  optimized_checkout_layout: ['accordion', 'tabs'],
};
const yes = (v) => v === 'yes' || v === '1' || v === true;

const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
const webhookUrl = (rp) => home(rp) + PATH.slice(1);
const oldWebhookUrl = (rp) => home(rp) + '?wc-api=wc_stripe';

async function fields(rp) {
  const c = await settings.load(rp);
  const o = await settings.own(rp);
  const box = (key, label, value, description) => ({ key, label, type: 'checkbox', value: value ? '1' : '0', description });
  const secretSet = (k, mode) => o[k] === true || (mode === 'test' ? !!c.secrets.test : !!c.secrets.live);
  const hookSet = (k, mode) => o[k] === true || !!c.webhook_secrets[mode];
  // Health (health.js): the last webhooks of the mode in use, the Stripe account, an outage. Admin screen only; a
  // read-only field (RP Shop 0.29.0 type info), one line each.
  const health = require('./health.js');
  let status = '';
  try {
    const a = c.secret ? await health.account(rp) : null;
    status = [(c.test ? 'Test mode: ' : 'Live mode: ') + (await health.statusMessage(rp, c.mode)), health.accountLine(a), (await health.inOutage(rp)) ? 'Stripe did not answer the store in the last few minutes.' : ''].filter(Boolean).join('\n');
  } catch (e) { status = 'The status could not be read. See Tools › Logs.'; }
  return [
    { key: 'health', label: 'Status', type: 'info', value: status, description: 'Checked again every day: you are told when Stripe needs account details or the webhook stops working.' },
    box('enabled', 'Enable Stripe', c.enabled, 'Customers can pay with Stripe at checkout: cards and the other payment methods you turn on in your Stripe dashboard (Settings › Payment methods). Needs the keys of the mode in use.'),
    { key: 'title', label: 'Title', type: 'text', value: c.title, description: 'The name customers see at checkout.' },
    { key: 'description', label: 'Description', type: 'textarea', value: c.description, description: 'Shown above the payment form.' },
    box('testmode', 'Test mode', c.test, 'Use your test keys: no real money moves. Turn off to take real payments with your live keys.'),
    { key: 'test_publishable_key', label: 'Test publishable key', type: 'text', value: c.publishables.test, description: 'Starts with pk_test_. Stripe dashboard › Developers › API keys.' },
    { key: 'test_secret_key', label: 'Test secret key', type: 'password', set: secretSet('test_secret_key', 'test'), description: 'Starts with sk_test_ or rk_test_. Checked with Stripe before it is saved. Leave empty to keep the saved one.' },
    { key: 'publishable_key', label: 'Live publishable key', type: 'text', value: c.publishables.live, description: 'Starts with pk_live_.' },
    { key: 'secret_key', label: 'Live secret key', type: 'password', set: secretSet('secret_key', 'live'), description: 'Starts with sk_live_ or rk_live_. Checked with Stripe before it is saved. Leave empty to keep the saved one.' },
    box('webhook_setup', 'Set up the webhook now', false, 'Creates the webhook in your Stripe account for the mode in use and stores its signing secret. Address: ' + webhookUrl(rp) + '. Old endpoints of this site (including ' + oldWebhookUrl(rp) + ') are removed.'),
    { key: 'test_webhook_secret', label: 'Test webhook signing secret', type: 'password', set: hookSet('test_webhook_secret', 'test'), description: 'Starts with whsec_. Filled in by "Set up the webhook now", or copy it from your Stripe dashboard.' },
    { key: 'webhook_secret', label: 'Live webhook signing secret', type: 'password', set: hookSet('webhook_secret', 'live'), description: 'Starts with whsec_.' },
    box('capture', 'Capture payments at once', c.capture, 'Off: the card is only authorized; capture it from the order screen within 7 days.'),
    box('saved_cards', 'Saved cards', c.saved_cards, 'Signed-in customers can save cards with Stripe and pay with them later. No card details are stored on this site.'),
    box('express_checkout', 'Express checkout buttons', c.express.on, 'Apple Pay, Google Pay, Link, Amazon Pay and other wallets your Stripe dashboard turns on, as buttons above the payment form, and on the pages chosen below. Apple Pay needs this site\'s domain registered with Stripe: done when you save with this on (not possible on a local address).'),
    box('express_on_product', 'Express buttons on product pages', c.express.where.product, 'Buy the product straight away with a wallet: the wallet gives the address, then shipping and tax are added. Coupons are used through the normal checkout.'),
    box('express_on_cart', 'Express buttons on the cart page', c.express.where.cart, 'Pay for the whole cart with a wallet.'),
    box('express_on_checkout', 'Express buttons on the checkout page', c.express.where.checkout, 'Above the checkout form, so customers can skip typing their address. Hidden when a coupon is applied (express pays the full price).'),
    { key: 'express_checkout_button_type', label: 'Express button text', type: 'select', value: ({ plain: 'default', buy: 'buy', donate: 'donate', book: 'book' })[c.express.type], options: { default: 'Logo only', buy: 'Buy', donate: 'Donate', book: 'Book' } },
    { key: 'express_checkout_button_theme', label: 'Express button colour', type: 'select', value: c.express.theme, options: { dark: 'Dark', light: 'Light', 'light-outline': 'Light with outline' } },
    { key: 'express_checkout_button_height', label: 'Express button height (px)', type: 'text', value: String(c.express.height), description: '40 to 55; shown at 44 or more so buttons are easy to tap. Width is always the full form width.' },
    { key: 'optimized_checkout_layout', label: 'Payment form layout', type: 'select', value: c.layout, options: { accordion: 'Accordion', tabs: 'Tabs' }, description: 'How the payment methods are shown when there is more than one.' },
    { key: 'statement_descriptor', label: 'Business name in wallets', type: 'text', value: c.descriptor, description: 'Shown in the Apple Pay and Google Pay sheets (the old plugin\'s Statement Descriptor). Up to 22 characters: letters, digits, spaces and simple punctuation, with at least one letter. Empty: the name in your Stripe account (Settings › Public details). What appears on card statements is set in your Stripe account too.' },
    box('is_short_statement_descriptor_enabled', 'Order number on card statements', c.order_number_suffix, 'Adds "O #<order number>" after your business name on customers\' card statements.'),
    box('logging', 'Debug log', c.logging, 'Writes each Stripe call (address, answer code and object ID) to Tools › Logs. Never card data or keys.'),
  ];
}

// Creates the endpoint for the mode in use; deletes this site's earlier ones. Returns an error text or ''.
async function setUpWebhook(rp, mode, secret) {
  const url = webhookUrl(rp);
  const list = await api.request(rp, 'GET', 'webhook_endpoints', { limit: 100 }, { secret });
  if (!list.ok) return 'The webhook was not set up: ' + list.error.message;
  const created = await api.request(rp, 'POST', 'webhook_endpoints', { url, enabled_events: EVENTS, api_version: api.API_VERSION, description: 'RP Shop Stripe Gateway', metadata: { created_by: SLUG } }, { secret });
  if (!created.ok || !/^whsec_/.test(String(created.data.secret || ''))) return 'The webhook was not set up: ' + (created.ok ? 'no signing secret returned' : created.error.message);
  // The new secret is stored before anything old is removed; if it can't be, the new endpoint goes and the old stay.
  try {
    await settings.saveOwn(rp, mode === 'test' ? { test_webhook_secret: created.data.secret, webhook_id_test: created.data.id } : { webhook_secret: created.data.secret, webhook_id_live: created.data.id });
  } catch (e) {
    await rp.log('Stripe webhook secret not stored: ' + String((e && e.message) || e).slice(0, 120), 'error');
    const newId = String(created.data.id || '').replace(/[^A-Za-z0-9_]/g, '');
    const d = newId ? await api.request(rp, 'DELETE', 'webhook_endpoints/' + newId, {}, { secret }) : { ok: false, error: { code: 'no_id' } };
    if (!d.ok) {
      await rp.log('new Stripe webhook ' + newId.slice(0, 40) + ' not removed: ' + d.error.code, 'warning');
      return 'The webhook was not set up: its signing secret could not be stored, and the new webhook could not be removed. Remove it in your Stripe dashboard (Developers › Webhooks). See Tools › Logs.';
    }
    return 'The webhook was not set up: its signing secret could not be stored. See Tools › Logs.';
  }
  const mine = [url, oldWebhookUrl(rp), home(rp).replace(/\/$/, '') + '/?wc-api=wc_stripe'];
  const stale = (Array.isArray(list.data.data) ? list.data.data : []).filter((w) => w && mine.includes(String(w.url)) && w.id !== created.data.id).slice(0, 20);
  // Bounded: this site's own endpoints only (at most 20).
  for (const w of stale) {
    const oldId = String(w.id || '').replace(/[^A-Za-z0-9_]/g, '');
    if (!oldId) continue;
    const d = await api.request(rp, 'DELETE', 'webhook_endpoints/' + oldId, {}, { secret });
    if (!d.ok) await rp.log('old Stripe webhook ' + oldId.slice(0, 40) + ' not removed: ' + d.error.code, 'warning');
  }
  return '';
}

// Apple Pay shows only on domains registered with Stripe (the old plugin did this too). After a save with express
// buttons on: register this site's host for the mode in use, once per host and mode. Local and IP hosts are skipped
// (Stripe refuses them). Failures don't undo the save: logged and told to the admins.
async function registerDomain(rp) {
  try {
    const c = await settings.load(rp);
    if (!c.express.on || !c.secret) return;
    const m = /^https:\/\/([a-z0-9.-]{1,253})(?::\d+)?\//i.exec(home(rp));
    const host = m ? m[1].toLowerCase() : '';
    if (!host || host === 'localhost' || /^[\d.]+$/.test(host) || !host.includes('.')) return;
    const ck = 'pm-domain:' + c.mode + ':' + host;
    if (await rp.cache.get(ck, 'rpshop-stripe')) return;
    const r = await api.request(rp, 'POST', 'payment_method_domains', { domain_name: host, enabled: true });
    // Already registered answers an error too: that is done as well.
    if (r.ok || /already/i.test(String(r.error.message || ''))) {
      await rp.cache.set(ck, 1, { group: 'rpshop-stripe', ttl: 29 * 86400 });
      return;
    }
    await rp.log('Apple Pay domain ' + host + ' not registered with Stripe: ' + (r.error.code || r.error.type), 'warning');
    await rp.notifyAdmins('Apple Pay domain not registered', 'Stripe did not register ' + host + ' for Apple Pay (' + String(r.error.message || r.error.code).slice(0, 150) + '). Add it in your Stripe dashboard: Settings › Payment method domains.', '', SLUG);
  } catch (e) {
    await rp.log('Apple Pay domain registration failed: ' + String((e && e.message) || e).slice(0, 150), 'warning');
  }
}

async function save(rp, values) {
  const errors = [];
  const next = {};
  for (const [k, raw] of Object.entries(values || {})) {
    const v = String(raw === undefined || raw === null ? '' : raw).trim();
    if (k === 'webhook_setup') continue;
    if (CHECKBOXES.includes(k)) next[k] = v === '1' ? 'yes' : 'no';
    else if (k === 'title') { if (!v || v.length > 80) errors.push('Title: 1 to 80 characters.'); else next.title = v; }
    else if (k === 'description') { if (v.length > 300) errors.push('Description: at most 300 characters.'); else next.description = v; }
    else if (SELECTS[k]) next[k] = SELECTS[k].includes(v) ? v : SELECTS[k][0];
    else if (k === 'statement_descriptor') {
      const clean = settings.cleanDescriptor(v);
      // Never changed silently: what is typed must already be what Stripe gets.
      if (v && clean !== v.replace(/\s+/g, ' ').trim()) errors.push('Business name in wallets: at most 22 characters, with at least one letter, plain letters, digits and punctuation only, and none of < > " \' \\ / * ( ) { } or HTML codes such as &amp;.');
      else next[k] = clean;
    }
    else if (k === 'express_checkout_button_height') {
      if (!/^\d{2}$/.test(v) || Number(v) < 40 || Number(v) > 55) errors.push('Express button height: a number from 40 to 55.');
      else next[k] = v;
    }
    else if (RE[k]) {
      const secret = settings.SECRETS.includes(k);
      if (secret && v === '') continue; // empty password: keep
      if (v !== '' && !RE[k].test(v)) { errors.push(k.replace(/_/g, ' ') + ': that does not look like a Stripe value of this kind.'); continue; }
      next[k] = v;
    }
  }
  // A new publishable key needs its secret key (keys are used as a pair from one place).
  const ownNow = await settings.own(rp);
  for (const [pub, sec, name] of [['test_publishable_key', 'test_secret_key', 'Test'], ['publishable_key', 'secret_key', 'Live']]) {
    if (next[pub] && !next[sec] && ownNow[sec] !== true) errors.push(name + ' keys: enter the secret key together with the publishable key.');
    if (next[sec] && !next[pub] && !ownNow[pub]) errors.push(name + ' keys: enter the publishable key together with the secret key.');
  }
  // New secret keys must work before they are saved.
  for (const [k, mode] of [['test_secret_key', 'test'], ['secret_key', 'live']]) {
    if (!next[k]) continue;
    const r = await api.request(rp, 'GET', 'balance', {}, { secret: next[k], mode });
    if (!r.ok) errors.push((mode === 'test' ? 'Test' : 'Live') + ' secret key: Stripe did not accept it (' + (r.error.message || r.error.code) + ').');
    else if (!!r.data.livemode !== (mode === 'live')) errors.push((mode === 'test' ? 'Test' : 'Live') + ' secret key is for the other mode.');
  }
  const after = await settings.load(rp, next);
  if (after.enabled && !after.ready) errors.push('Stripe can be turned on only with both keys of the mode in use (' + after.mode + ').');
  if (errors.length) return { handled: true, errors };
  try {
    await settings.saveOwn(rp, next);
  } catch (e) {
    await rp.log('Stripe settings not saved: ' + String((e && e.message) || e).slice(0, 200), 'error');
    return { handled: true, errors: ['The settings could not be saved. See Tools › Logs.'] };
  }
  await registerDomain(rp);
  if (String(values.webhook_setup || '') === '1') {
    const c = await settings.load(rp);
    if (!c.secret) return { handled: true, errors: ['Settings saved. The webhook needs the secret key of the mode in use.'] };
    const err = await setUpWebhook(rp, c.mode, c.secret);
    if (err) return { handled: true, errors: ['Settings saved. ' + err] };
  }
  return { handled: true, errors: [] };
}

function register(rp) {
  // RP Shop 0.29.0 names the gateway it asks about: the fields (and their Stripe status) only when it is this one.
  rp.addFilter('rpshop_gateway_settings', async (list, gatewayId) => (gatewayId && gatewayId !== ID ? list : [].concat(Array.isArray(list) ? list : [], { gateway: ID, fields: await fields(rp) })), 10, 2);
  rp.addFilter('rpshop_gateway_settings_save', async (res, gatewayId, values) => {
    if (gatewayId !== ID || (rp.context() || {}).fired_by !== 'rp-shop') return res;
    if (!(await rp.currentUserCan('manage_options'))) return { handled: true, errors: ['Only administrators can change the Stripe settings.'] };
    return save(rp, values);
  }, 10, 3);
}

module.exports = { register, webhookUrl, EVENTS };
