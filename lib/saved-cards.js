// Saved cards: kept by Stripe on the customer (no card data here), listed and removed through RP Shop's account
// screen (filters rpshop_saved_methods, rpshop_saved_method_delete) and offered on the payment page.
// Cards saved by WooCommerce Stripe Gateway are on the same customer, so they show up as they are.
const api = require('./stripe-api.js');
const customer = require('./customer.js');
const settings = require('./settings.js');

const GROUP = 'rpshop-stripe';
const PM_RE = /^pm_[A-Za-z0-9]{6,60}$/;
const BRANDS = { visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', diners: 'Diners Club', jcb: 'JCB', unionpay: 'UnionPay', cartes_bancaires: 'Cartes Bancaires', eftpos_au: 'eftpos', interac: 'Interac' };

const last4 = (x) => String((x && x.last4) || '').replace(/\D/g, '').slice(0, 4);
const label = (card) => (BRANDS[String(card.brand || '')] || 'Card') + ' ending in ' + last4(card);
const expires = (card) => String(card.exp_month || '').padStart(2, '0') + '/' + String(card.exp_year || '').slice(-2);
// Reusable methods as WooCommerce Stripe Gateway lists them (UPE is_reusable): cards, bank debits, Link, wallets
// that keep a mandate. Words only from Stripe's fields (no names, no emails).
const KINDS = {
  card: (pm) => label(pm.card || {}),
  sepa_debit: (pm) => 'SEPA Direct Debit ending in ' + last4(pm.sepa_debit),
  us_bank_account: (pm) => 'Bank account' + (pm.us_bank_account && pm.us_bank_account.bank_name ? ' (' + String(pm.us_bank_account.bank_name).slice(0, 40) + ')' : '') + ' ending in ' + last4(pm.us_bank_account),
  bacs_debit: (pm) => 'Bacs Direct Debit ending in ' + last4(pm.bacs_debit),
  au_becs_debit: (pm) => 'BECS Direct Debit ending in ' + last4(pm.au_becs_debit),
  acss_debit: (pm) => 'Pre-authorized debit ending in ' + last4(pm.acss_debit),
  link: () => 'Link',
  cashapp: () => 'Cash App Pay',
  amazon_pay: () => 'Amazon Pay',
  klarna: () => 'Klarna',
};

// The customer's reusable payment methods [{id, type, label, expires, brand}] (max 10), cached 5 minutes per mode and
// customer. o.cards: cards only (the payment page offers saved cards only, as before).
async function list(rp, mode, customerId, o = {}) {
  if (!customer.CUS_RE.test(String(customerId || ''))) return [];
  const ck = 'pms2:' + mode + ':' + customerId;
  let all = null;
  try {
    const hit = await rp.cache.get(ck, GROUP);
    if (Array.isArray(hit)) all = hit;
  } catch (e) { /* ask Stripe */ }
  if (!all) all = await fetchAll(rp, ck, customerId);
  return o.cards ? all.filter((x) => x.type === 'card') : all;
}

async function fetchAll(rp, ck, customerId) {
  // All types in one call (Stripe lists every type when none is given).
  const r = await api.request(rp, 'GET', 'customers/' + customerId + '/payment_methods', { limit: 20 });
  if (!r.ok) return [];
  const out = (Array.isArray(r.data.data) ? r.data.data : [])
    .filter((pm) => pm && PM_RE.test(String(pm.id)) && KINDS[String(pm.type)])
    .slice(0, 20)
    .map((pm) => ({ id: pm.id, type: String(pm.type), label: KINDS[pm.type](pm).slice(0, 80), expires: pm.type === 'card' && pm.card ? expires(pm.card) : '', brand: pm.card ? String(pm.card.brand || '').slice(0, 30) : '' }));
  try { await rp.cache.set(ck, out, { group: GROUP, ttl: 300 }); } catch (e) { /* asked again next time */ }
  return out;
}

async function forget(rp, mode, customerId) {
  try { await rp.cache.delete('pms2:' + mode + ':' + customerId, GROUP); } catch (e) { /* expires in 5 minutes */ }
}

// Does this saved method belong to this customer? Asks Stripe (never trusts the list cache for a payment).
// o.cardOnly: and is it a card (the payment page pays with saved cards only).
async function owns(rp, customerId, pmId, o = {}) {
  if (!PM_RE.test(String(pmId || '')) || !customer.CUS_RE.test(String(customerId || ''))) return false;
  const r = await api.request(rp, 'GET', 'payment_methods/' + pmId, {});
  return !!(r.ok && r.data && r.data.customer === customerId && (!o.cardOnly || r.data.type === 'card'));
}

function register(rp) {
  rp.addFilter('rpshop_saved_methods', async (methods, userId) => {
    if ((rp.context() || {}).fired_by !== 'rp-shop') return methods;
    const c = await settings.load(rp);
    if (!c.ready || !c.saved_cards) return methods;
    const cus = await customer.storedId(rp, userId);
    if (!cus) return methods;
    // Back from Stripe after adding one (a bank page or 3D Secure): the list is read fresh.
    const g = (rp.request() || {}).get || {};
    if (g.setup_intent || g.redirect_status) await forget(rp, c.mode, cus);
    const all = await list(rp, c.mode, cus);
    return [].concat(Array.isArray(methods) ? methods : [], all.map((x) => ({ gateway: 'stripe', id: x.id, label: x.label, expires: x.expires })));
  }, 10, 2);

  rp.addFilter('rpshop_saved_method_delete', async (res, gateway, id, userId) => {
    if (gateway !== 'stripe' || (rp.context() || {}).fired_by !== 'rp-shop') return res;
    const c = await settings.load(rp);
    const cus = await customer.storedId(rp, userId);
    if (!c.ready || !cus || !(await owns(rp, cus, id))) return { handled: true, ok: false };
    const r = await api.request(rp, 'POST', 'payment_methods/' + id + '/detach', {});
    await forget(rp, c.mode, cus);
    return { handled: true, ok: !!r.ok };
  }, 10, 4);
}

module.exports = { list, forget, owns, register, label, PM_RE };
