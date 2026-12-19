// Personal data (Tools › Export / Erase Personal Data), as WooCommerce Stripe Gateway's privacy class did: for an
// email address, the Stripe records this plugin keeps on that person's orders and account. Erasing removes them here
// (the Stripe customer and payments stay in the Stripe account: Stripe's own tools erase there, as with the old
// plugin). Only the core fires these filters (it checks the request was confirmed).
const orders = require('./orders.js');

const GROUP_ID = 'rpshop-stripe';
const GROUP_LABEL = 'Stripe payments';
const MAX = 100;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}$/;
const ORDER_KEYS = ['_stripe_customer_id', '_stripe_source_id', '_stripe_card_brand', '_stripe_intent_id'];
// Erased: what identifies the person or their card. The payment ID stays (refunds and the accounts need it).
const ERASE_KEYS = ['_stripe_customer_id', '_stripe_source_id', '_stripe_card_brand'];
const USER_KEYS = ['wp__stripe_customer_id', '_stripe_customer_id'];

// This gateway's orders billed to that address (at most MAX, one query with their meta).
async function ordersOf(rp, email) {
  const r = await rp.queryPosts({
    post_type: 'shop_order',
    post_status: orders.STATUSES.concat(['wc-checkout-draft']),
    posts_per_page: MAX,
    orderby: 'ID',
    order: 'DESC',
    // As typed and in lower case (some databases compare text with case).
    meta_query: [{ key: '_billing_email', value: [...new Set([email, email.toLowerCase()])], compare: 'IN' }, { key: '_payment_method', value: orders.GATEWAYS, compare: 'IN' }],
  }, { metaKeys: ORDER_KEYS.concat(['_customer_user', '_billing_email']), content: false });
  // The address must match exactly (the database may compare without case or accents).
  return ((r && r.posts) || []).filter((p) => String((p.meta || p)._billing_email || '').toLowerCase() === email.toLowerCase());
}

const str = (v) => (v === undefined || v === null ? '' : String(v));

// Accounts whose own email is this address: found by a user search, plus the accounts behind those orders (an
// account that once billed an order to someone else's address is not that person, so every one is checked).
// At most 5; rp.api acts as the site's administrator (core REST, context=edit shows the email).
async function accountsOf(rp, list, email) {
  let searched = [];
  try {
    const r = await rp.api('GET', '/wp/v2/users?search=' + encodeURIComponent(email) + '&context=edit&per_page=5');
    searched = (Array.isArray(r) ? r : []).filter((u) => u && String(u.email || '').toLowerCase() === email.toLowerCase()).map((u) => Number(u.id));
  } catch (e) { searched = []; }
  const ids = [...new Set(searched.concat(list.map((p) => Number((p.meta || p)._customer_user))).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 5);
  const out = [];
  for (const uid of ids) {
    try {
      const u = await rp.api('GET', '/wp/v2/users/' + uid + '?context=edit');
      if (u && Number(u.id) === uid && String(u.email || '').toLowerCase() === email.toLowerCase()) out.push(uid);
    } catch (e) { /* not readable: left out */ }
  }
  return out;
}

async function exportData(rp, items, email) {
  const list = Array.isArray(items) ? items : [];
  // Only the core fires this filter (docs: protocol › Hooks), after the person confirmed the request.
  if (!EMAIL_RE.test(String(email || ''))) return list;
  const out = [];
  const found = await ordersOf(rp, String(email));
  for (const p of found) {
    const m = p.meta || p;
    const data = [
      { name: 'Order', value: '#' + p.id },
      { name: 'Stripe payment ID', value: str(m._stripe_intent_id) },
      { name: 'Stripe customer ID', value: str(m._stripe_customer_id) },
      { name: 'Stripe payment method ID', value: str(m._stripe_source_id) },
      { name: 'Card brand', value: str(m._stripe_card_brand) },
    ].filter((d) => d.value);
    if (data.length > 1) out.push({ group_id: GROUP_ID, group_label: GROUP_LABEL, item_id: 'stripe-order-' + p.id, data });
  }
  // The customer ID kept on the person's own account (at most 5 accounts, 2 reads each).
  for (const uid of await accountsOf(rp, found, String(email))) {
    for (const k of USER_KEYS) {
      let v = '';
      try { v = str(await rp.getUserMeta(uid, k)); } catch (e) { v = ''; }
      if (/^cus_[A-Za-z0-9]{6,60}$/.test(v)) {
        out.push({ group_id: GROUP_ID, group_label: GROUP_LABEL, item_id: 'stripe-account-' + uid, data: [{ name: 'Stripe customer ID (account)', value: v }] });
        break;
      }
    }
  }
  return list.concat(out);
}

async function eraseData(rp, res, email) {
  const r = res && typeof res === 'object' ? res : { items_removed: 0, items_retained: 0, messages: [] };
  if (!EMAIL_RE.test(String(email || ''))) return r;
  let removed = 0;
  let retained = 0;
  const list = await ordersOf(rp, String(email));
  // Bounded: at most MAX orders, 3 meta deletes each (an admin's confirmed erasure request, not a page view).
  for (const p of list) {
    const m = p.meta || p;
    for (const k of ERASE_KEYS) {
      if (!str(m[k])) continue;
      try { await rp.deletePostMeta(Number(p.id), k); removed++; } catch (e) { await rp.log('order #' + p.id + ': ' + k + ' not erased', 'warning'); }
    }
    if (str(m._stripe_intent_id)) retained++;
  }
  for (const uid of await accountsOf(rp, list, String(email))) {
    for (const k of USER_KEYS) {
      try {
        if (!/^cus_/.test(str(await rp.getUserMeta(uid, k)))) continue;
        await rp.deleteUserMeta(uid, k);
        removed++;
      } catch (e) { /* kept by the core (its own wp_ keys) */ }
    }
  }
  const messages = Array.isArray(r.messages) ? r.messages.slice() : [];
  if (list.length) messages.push('Stripe: payment IDs are kept on the orders for refunds and accounting. The customer and payments in your Stripe account are not changed here; erase them in Stripe if needed.');
  if (list.length >= MAX) messages.push('Stripe: more than ' + MAX + ' orders: run the erasure again for the rest.');
  return Object.assign({}, r, { items_removed: (Number(r.items_removed) || 0) + removed, items_retained: (Number(r.items_retained) || 0) + retained, messages });
}

function register(rp) {
  rp.addFilter('wp_privacy_personal_data_exporters', (items, email) => exportData(rp, items, email), 10, 2);
  rp.addFilter('wp_privacy_personal_data_erasers', (res, email) => eraseData(rp, res, email), 10, 2);
}

module.exports = { register };
