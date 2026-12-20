// Effective settings: this plugin's own option `rpshop_stripe_settings` (one object, edited in Shop › Settings ›
// Payments › Stripe, see settings-screen.js), falling back field by field to the old WooCommerce Stripe Gateway
// option `woocommerce_stripe_settings`, so a store moved from WordPress keeps its keys and choices.
// Secrets (secret keys, webhook secrets) stay inside this plugin: never returned to rp-shop, logged or printed.
const { asObject } = require('./php.js');

const OWN = 'rpshop_stripe_settings';
const OLD = 'woocommerce_stripe_settings';

// Field -> default (WooCommerce Stripe Gateway 11.3.0 defaults, includes/admin/stripe-settings.php).
const DEFAULTS = {
  enabled: 'no',
  title: 'Credit / Debit Card',
  description: 'Pay with your credit card via Stripe.',
  testmode: 'yes',
  test_publishable_key: '',
  test_secret_key: '',
  publishable_key: '',
  secret_key: '',
  test_webhook_secret: '',
  webhook_secret: '',
  capture: 'yes',
  // The old plugin's switch for the order number suffix on card statements (11.x UPE settings).
  is_short_statement_descriptor_enabled: 'no',
  // The old plugin's statement descriptor: the business name in Apple Pay / Google Pay sheets (0.6.0). Empty: Stripe
  // uses the account's own (Settings › Public details).
  statement_descriptor: '',
  saved_cards: 'yes',
  // Express buttons (Apple Pay, Google Pay, Link, Amazon Pay...: whichever the Stripe dashboard turns on), payment page.
  express_checkout: 'yes',
  express_checkout_button_type: 'default',
  express_checkout_button_theme: 'dark',
  express_checkout_button_height: '44',
  // Where else the express buttons show (0.4.0; the payment page always has them when express is on). Unset: the
  // old plugin's location list decides (express_checkout_button_locations), else on.
  express_on_product: '',
  express_on_cart: '',
  express_on_checkout: '',
  optimized_checkout_layout: 'accordion',
  logging: 'no',
};
const FIELDS = Object.keys(DEFAULTS);
const SECRETS = ['test_secret_key', 'secret_key', 'test_webhook_secret', 'webhook_secret'];

// As WooCommerce Stripe Gateway's clean_statement_descriptor: no tags, entities or < > \ * " ' / ( ) { }, Latin
// letters, digits, spaces and punctuation only, at most 22 characters; at least one letter, else nothing.
function cleanDescriptor(v) {
  const s = String(v || '').replace(/<[^>]*>/g, '').replace(/&#?[a-z0-9]{2,8};/gi, '').replace(/[<>\\*"'/(){}]/g, '')
    .replace(/[^A-Za-z0-9\sÀ-ÿ\p{P}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 22).trim();
  return /[A-Za-zÀ-ÿ]/.test(s) ? s : '';
}

const str = (v) => (typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const yes = (v) => v === true || v === 1 || v === '1' || v === 'yes' || v === 'on';
const set = (v) => str(v) !== '';

// The old plugin showed express buttons only where its location list said; this store has them on the payment page,
// the old 'checkout' location. A list without it counts as off (unless saved here since).
function oldExpressHere(old, where = 'checkout') {
  const list = old.express_checkout_button_locations;
  if (!list || typeof list !== 'object') return true;
  return Object.values(list).map(String).includes(where);
}

// Saved own values (no fallback). Secrets only as set / not set.
async function own(rp) {
  const o = asObject(await rp.getOption(OWN)) || {};
  const out = {};
  for (const f of FIELDS) out[f] = SECRETS.includes(f) ? set(o[f]) : str(o[f]);
  return out;
}

// Raw own object for saving (secrets included: settings-screen.js only).
async function ownRaw(rp) {
  const raw = await rp.getOption(OWN);
  const o = asObject(raw);
  // A stored value that can't be read must never be overwritten with only the new fields (secrets would be lost).
  if (!o && raw !== null && raw !== undefined && raw !== '' && raw !== false) throw new Error('settings not stored (unreadable)');
  if (!o) return {};
  const out = {};
  for (const k of FIELDS.concat(['webhook_id_test', 'webhook_id_live'])) if (o[k] !== undefined && o[k] !== null) out[k] = str(o[k]);
  return out;
}

async function saveOwn(rp, values) {
  last = { id: null, value: null };
  const next = Object.assign(await ownRaw(rp), values);
  const r = await rp.updateOption(OWN, next);
  last = { id: null, value: null };
  // The core's own words are not logged (they could repeat a value): key names only.
  if (r && r.error) throw new Error('settings not stored (refused)');
  // Read back: a save only counts when the values can be read again (never report "saved" otherwise).
  const back = asObject(await rp.getOption(OWN)) || {};
  const lost = Object.keys(values).filter((k) => str(back[k]) !== str(next[k]));
  if (lost.length) throw new Error('settings not stored (' + lost.slice(0, 5).join(', ') + ')');
}

let last = { id: null, value: null };
// One read per request (the gateway list, payment form and routes each ask). pending: values about to be saved.
async function load(rp, pending) {
  const rid = ((rp.request && rp.request()) || {}).id || null;
  if (!pending && rid && last.id === rid) return last.value;
  const value = read(rp, pending);
  if (!pending && rid) last = { id: rid, value };
  try {
    return await value;
  } catch (e) {
    if (last.value === value) last = { id: null, value: null };
    throw e;
  }
}

async function read(rp, pending) {
  const o = Object.assign({}, asObject(await rp.getOption(OWN)) || {}, pending || {});
  // Through takes_over woocommerce_stripe (handed out by rp-shop); a refusal must not break checkout.
  let oldRaw = null;
  try { oldRaw = await rp.getOption(OLD); } catch (e) { oldRaw = null; }
  const old = asObject(oldRaw) || {};
  const oldVals = Object.assign({}, old);
  if (!oldExpressHere(old) && !set(o.express_checkout)) oldVals.express_checkout = 'no';
  // Description may be saved empty on purpose (own value present, even '').
  const pick = (f) => (set(o[f]) || (f === 'description' && typeof o[f] === 'string') ? str(o[f]) : set(oldVals[f]) ? str(oldVals[f]) : DEFAULTS[f]);
  // Keys per mode come as a pair from one source, never one of each.
  const pair = (pub, sec) => (set(o[pub]) && set(o[sec]) ? [str(o[pub]), str(o[sec]), 'settings'] : set(old[pub]) && set(old[sec]) ? [str(old[pub]), str(old[sec]), 'woocommerce'] : ['', '', 'none']);
  const test = yes(pick('testmode'));
  const [tPub, tSec, tFrom] = pair('test_publishable_key', 'test_secret_key');
  const [lPub, lSec, lFrom] = pair('publishable_key', 'secret_key');
  const layout = pick('optimized_checkout_layout') === 'tabs' ? 'tabs' : 'accordion';
  const c = {
    enabled: yes(pick('enabled')),
    title: pick('title').slice(0, 80),
    description: pick('description').slice(0, 300),
    test,
    mode: test ? 'test' : 'live',
    publishable: test ? tPub : lPub,
    secret: test ? tSec : lSec,
    keys_from: test ? tFrom : lFrom,
    // Both modes' webhook secrets: an event is checked against its own mode's secret.
    webhook_secrets: { test: pick('test_webhook_secret'), live: pick('webhook_secret') },
    // The other mode's secret key: only to look up events and orders of that mode (refunds of old live orders while testing).
    secrets: { test: tSec, live: lSec },
    publishables: { test: tPub, live: lPub },
    capture: yes(pick('capture')),
    order_number_suffix: yes(pick('is_short_statement_descriptor_enabled')),
    descriptor: cleanDescriptor(pick('statement_descriptor')),
    saved_cards: yes(pick('saved_cards')),
    express: {
      on: yes(pick('express_checkout')),
      // Stripe button types: plain / buy / donate / book (the old 'default' = icon only = plain).
      type: { default: 'plain', buy: 'buy', donate: 'donate', book: 'book' }[pick('express_checkout_button_type')] || 'plain',
      theme: ['dark', 'light', 'light-outline'].includes(pick('express_checkout_button_theme')) ? pick('express_checkout_button_theme') : 'dark',
      // Stripe allows 40 to 55 px.
      height: Math.min(55, Math.max(40, parseInt(pick('express_checkout_button_height'), 10) || 44)),
      // Product, cart and checkout pages (express pay route and buttons, lib/express-*.js).
      where: {
        product: set(o.express_on_product) ? yes(str(o.express_on_product)) : oldExpressHere(old, 'product'),
        cart: set(o.express_on_cart) ? yes(str(o.express_on_cart)) : oldExpressHere(old, 'cart'),
        checkout: set(o.express_on_checkout) ? yes(str(o.express_on_checkout)) : oldExpressHere(old, 'checkout'),
      },
    },
    layout,
    logging: yes(pick('logging')),
    webhook_ids: { test: str(o.webhook_id_test), live: str(o.webhook_id_live) },
  };
  c.ready = !!(c.publishable && c.secret);
  return c;
}

module.exports = { load, own, ownRaw, saveOwn, cleanDescriptor, FIELDS, DEFAULTS, SECRETS };
