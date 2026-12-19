// Stripe customers for signed-in shoppers. The ID lives in user meta as WooCommerce Stripe Gateway kept it:
// update_user_option('_stripe_customer_id') wrote '<table prefix>_stripe_customer_id' (wp__stripe_customer_id with the
// default prefix; other prefixes are not read);
// get_user_option also reads the plain '_stripe_customer_id'. Moved stores keep their customers and saved cards.
// A customer missing in the current mode (test keys, live customer ID) is made again, as the old plugin did.
const api = require('./stripe-api.js');

const PLAIN = '_stripe_customer_id';
// What update_user_option wrote with WordPress's default table prefix. Only these two keys are trusted (a key any
// other plugin could let users write must never point a shopper at someone else's Stripe customer).
const PREFIXED = 'wp_' + PLAIN;
const CUS_RE = /^cus_[A-Za-z0-9]{6,60}$/;
const GROUP = 'rpshop-stripe';

// {key, id} of the stored customer (id '' when none): the prefixed key first, as get_user_option read it.
async function stored(rp, userId) {
  // The core keeps some wp_ user meta out of plugins' reach: a refused read counts as none (the plain key follows).
  let prefixed = '';
  try { prefixed = String((await rp.getUserMeta(userId, PREFIXED)) || ''); } catch (e) { prefixed = ''; }
  if (CUS_RE.test(prefixed)) return { key: PREFIXED, id: prefixed };
  let plain = '';
  try { plain = String((await rp.getUserMeta(userId, PLAIN)) || ''); } catch (e) { plain = ''; }
  return { key: PLAIN, id: CUS_RE.test(plain) ? plain : '' };
}

// Does the customer exist in this mode? Cached a day (positive answers only).
async function exists(rp, mode, id) {
  const ck = 'cus-ok:' + mode + ':' + id;
  try { if (await rp.cache.get(ck, GROUP)) return true; } catch (e) { /* ask Stripe */ }
  const r = await api.request(rp, 'GET', 'customers/' + id, {});
  if (r.ok && !r.data.deleted) {
    try { await rp.cache.set(ck, 1, { group: GROUP, ttl: 86400 }); } catch (e) { /* asked again next time */ }
    return true;
  }
  if (api.unknown(r)) throw new Error('Stripe did not answer');
  return false;
}

// The current mode's customer ID for this user, or '' (none and create false). Throws when Stripe can't be reached.
// billing: {name, email, phone} from the order, for a new customer.
async function forUser(rp, mode, userId, create, billing = {}) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return '';
  const s = await stored(rp, uid);
  if (s.id && (await exists(rp, mode, s.id))) return s.id;
  if (!create) return '';
  const u = ((rp.context() || {}).user) || {};
  const name = String(billing.name || '').slice(0, 100);
  const r = await api.request(rp, 'POST', 'customers', {
    email: String(billing.email || '').slice(0, 190) || undefined,
    name: name || undefined,
    phone: String(billing.phone || '').slice(0, 40) || undefined,
    description: ('Name: ' + name + (u.id === uid && u.login ? ', Username: ' + String(u.login).slice(0, 60) : '')).slice(0, 300),
    metadata: { user_id: String(uid), site_url: String((((rp.context() || {}).site) || {}).url || '').slice(0, 200) },
  }, { idempotencyKey: 'rpshop-stripe-cus-' + mode + '-' + uid + '-' + (s.id || 'new') });
  if (!r.ok || !CUS_RE.test(String(r.data.id || ''))) {
    if (api.unknown(r)) throw new Error('Stripe did not answer');
    await rp.log('Stripe customer for user #' + uid + ' not created: ' + ((r.error && r.error.code) || 'bad_id'), 'warning');
    return '';
  }
  await rp.updateUserMeta(uid, s.key, r.data.id);
  try { await rp.cache.set('cus-ok:' + mode + ':' + r.data.id, 1, { group: GROUP, ttl: 86400 }); } catch (e) { /* fine */ }
  return r.data.id;
}

// Stored ID without checking Stripe (saved-card listing checks ownership itself).
async function storedId(rp, userId) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return '';
  return (await stored(rp, uid)).id;
}

module.exports = { forUser, storedId, CUS_RE };
