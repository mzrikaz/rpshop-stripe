// Saved cards: kept by Stripe on the customer (no card data here), listed and removed through RP Shop's account
// screen (filters rpshop_saved_methods, rpshop_saved_method_delete) and offered on the payment page.
// Cards saved by WooCommerce Stripe Gateway are on the same customer, so they show up as they are.
const api = require('./stripe-api.js');
const customer = require('./customer.js');
const settings = require('./settings.js');

const GROUP = 'rpshop-stripe';
const PM_RE = /^pm_[A-Za-z0-9]{6,60}$/;
const BRANDS = { visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', diners: 'Diners Club', jcb: 'JCB', unionpay: 'UnionPay', cartes_bancaires: 'Cartes Bancaires', eftpos_au: 'eftpos', interac: 'Interac' };

const label = (card) => (BRANDS[String(card.brand || '')] || 'Card') + ' ending in ' + String(card.last4 || '').replace(/\D/g, '').slice(0, 4);
const expires = (card) => String(card.exp_month || '').padStart(2, '0') + '/' + String(card.exp_year || '').slice(-2);

// The customer's cards [{id, label, expires, brand}] (max 10), cached 5 minutes per mode and customer.
async function list(rp, mode, customerId) {
  if (!customer.CUS_RE.test(String(customerId || ''))) return [];
  const ck = 'pms:' + mode + ':' + customerId;
  try {
    const hit = await rp.cache.get(ck, GROUP);
    if (Array.isArray(hit)) return hit;
  } catch (e) { /* ask Stripe */ }
  const r = await api.request(rp, 'GET', 'customers/' + customerId + '/payment_methods', { type: 'card', limit: 10 });
  if (!r.ok) return [];
  const out = (Array.isArray(r.data.data) ? r.data.data : [])
    .filter((pm) => pm && PM_RE.test(String(pm.id)) && pm.card)
    .slice(0, 10)
    .map((pm) => ({ id: pm.id, label: label(pm.card), expires: expires(pm.card), brand: String(pm.card.brand || '').slice(0, 30) }));
  try { await rp.cache.set(ck, out, { group: GROUP, ttl: 300 }); } catch (e) { /* asked again next time */ }
  return out;
}

async function forget(rp, mode, customerId) {
  try { await rp.cache.delete('pms:' + mode + ':' + customerId, GROUP); } catch (e) { /* expires in 5 minutes */ }
}

// Does this saved card belong to this customer? Asks Stripe (never trusts the list cache for a payment).
async function owns(rp, customerId, pmId) {
  if (!PM_RE.test(String(pmId || '')) || !customer.CUS_RE.test(String(customerId || ''))) return false;
  const r = await api.request(rp, 'GET', 'payment_methods/' + pmId, {});
  return !!(r.ok && r.data && r.data.customer === customerId);
}

function register(rp) {
  rp.addFilter('rpshop_saved_methods', async (methods, userId) => {
    if ((rp.context() || {}).fired_by !== 'rp-shop') return methods;
    const c = await settings.load(rp);
    if (!c.ready || !c.saved_cards) return methods;
    const cus = await customer.storedId(rp, userId);
    if (!cus) return methods;
    const cards = await list(rp, c.mode, cus);
    return [].concat(Array.isArray(methods) ? methods : [], cards.map((x) => ({ gateway: 'stripe', id: x.id, label: x.label, expires: x.expires })));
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
