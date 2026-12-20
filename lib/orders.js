// Reads RP Shop orders (WooCommerce format: shop_order post + meta) and writes this plugin's _stripe_* order meta
// (the same keys WooCommerce Stripe Gateway wrote, so old and new orders read alike). Status changes and notes are
// RP Shop's: this plugin reports payments through RP Shop's actions only.
const STATUSES = ['wc-pending', 'wc-processing', 'wc-on-hold', 'wc-phauthorized', 'wc-completed', 'wc-cancelled', 'wc-refunded', 'wc-failed'];
const META = [
  '_order_key', '_customer_user', '_payment_method', '_order_total', '_order_currency', '_order_tax', '_transaction_id',
  '_billing_first_name', '_billing_last_name', '_billing_email', '_billing_phone', '_billing_address_1', '_billing_address_2',
  '_billing_city', '_billing_state', '_billing_postcode', '_billing_country', '_created_via', '_rps_checkout_page',
  '_stripe_intent_id', '_stripe_customer_id', '_stripe_charge_captured', '_stripe_currency', '_rpshop_stripe_unclear',
  // Delivery address: sent to Stripe as `shipping` (methods such as Afterpay / Clearpay need it).
  '_shipping_first_name', '_shipping_last_name', '_shipping_address_1', '_shipping_address_2', '_shipping_city', '_shipping_state',
  '_shipping_postcode', '_shipping_country', '_shipping_phone',
  // RP Shop's: on hold waiting for the gateway (reconcile), and a lost dispute (never payable again; RP Shop 0.27.0).
  '_rps_awaiting_gateway', '_rps_dispute_lost',
  // RP Shop 0.30.0: WooCommerce's cart hash (duplicate payment check, duplicate.js).
  '_cart_hash',
];
// Ours to write (WooCommerce Stripe Gateway names).
const WRITABLE = ['_stripe_intent_id', '_stripe_customer_id', '_stripe_charge_captured', '_stripe_fee', '_stripe_net', '_stripe_currency', '_stripe_source_id', '_stripe_card_brand', '_stripe_refund_id', '_stripe_upe_payment_type',
  // Own: a payment request Stripe didn't answer ({ik, at, pm, cus, save, to}), replayed or looked up on the next try.
  '_rpshop_stripe_unclear',
  // Multibanco reference (the old plugin's key) and the voucher page of Boleto / OXXO / Multibanco / Konbini (own).
  '_stripe_multibanco', '_rpshop_stripe_voucher_url',
  // Failed refunds already emailed (ids, comma-separated; emails.js).
  '_rpshop_stripe_refund_failed'];
// Older gateway ids WooCommerce Stripe Gateway gave orders paid with other methods ('stripe_' + Stripe's method type,
// plus the legacy 'stripe_sepa'). New orders all use 'stripe'; old ones keep their id and are handled the same way
// (RP Shop 0.26.0 gateway aliases: refunds, capture, payment reports).
const ALIASES = ['ideal', 'bancontact', 'eps', 'p24', 'giropay', 'sofort', 'alipay', 'wechat_pay', 'blik', 'klarna', 'affirm',
  'afterpay_clearpay', 'cashapp', 'multibanco', 'boleto', 'oxxo', 'sepa', 'sepa_debit', 'us_bank_account', 'acss_debit', 'bacs_debit',
  'au_becs_debit', 'link', 'amazon_pay', 'konbini', 'paypal', 'revolut_pay', 'mobilepay'].map((m) => 'stripe_' + m);
const GATEWAYS = ['stripe'].concat(ALIASES);

async function get(rp, id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  const r = await rp.queryPosts({ post_type: 'shop_order', post__in: [n], post_status: STATUSES, posts_per_page: 1 }, { metaKeys: META, content: false });
  const p = ((r && r.posts) || [])[0];
  if (!p) return null;
  const m = p.meta || p;
  const s = (k) => String(m[k] === undefined || m[k] === null ? '' : m[k]);
  return { id: Number(p.id), status: String(p.status || ''), date: p.date, meta: m, s };
}

// Order + key check in constant time. Returns the order or null.
async function withKey(rp, id, key) {
  const o = await get(rp, id);
  if (!o || !o.s('_order_key') || !key) return null;
  return (await rp.safeEqual(o.s('_order_key'), String(key))) ? o : null;
}

const ours = (o) => !!o && GATEWAYS.includes(o.s('_payment_method'));

// Writes several _stripe_* keys (only those this plugin owns). Errors logged, never thrown: the payment stands.
// True when every value was saved. Values are short (IDs, amounts); the unclear record is about 1 KB at most.
async function writeMeta(rp, orderId, values) {
  let all = true;
  for (const [k, v] of Object.entries(values)) {
    if (!WRITABLE.includes(k) || v === undefined || v === null) continue;
    try {
      const r = await rp.updatePostMeta(orderId, k, String(v).slice(0, 4000));
      if (r && r.error) throw new Error(String(r.error));
    } catch (e) {
      all = false;
      await rp.log('order #' + orderId + ': ' + k + ' not saved: ' + String((e && e.message) || e).slice(0, 150), 'warning');
    }
  }
  return all;
}

async function clearMeta(rp, orderId, key) {
  if (!WRITABLE.includes(key)) return;
  try { await rp.deletePostMeta(orderId, key); } catch (e) { await rp.log('order #' + orderId + ': ' + key + ' not cleared', 'warning'); }
}

// Orders of this gateway still waiting (pending or on hold) with a Stripe intent, placed between `from` and `to`
// (whole days 'YYYY-MM-DD'), newest first, at most `limit` (one query with their meta).
// Dates: whole days (the form the core's date_query documents); callers narrow further by the intent's own time.
async function waiting(rp, from, to, limit) {
  const r = await rp.queryPosts({
    post_type: 'shop_order',
    post_status: ['wc-pending', 'wc-on-hold'],
    posts_per_page: Math.min(50, Math.max(1, limit)),
    orderby: 'date',
    order: 'DESC',
    date_query: [{ after: from, before: to, inclusive: true }],
    meta_query: [{ key: '_stripe_intent_id', compare: 'EXISTS' }, { key: '_payment_method', value: GATEWAYS, compare: 'IN' }],
  }, { metaKeys: META, content: false });
  return ((r && r.posts) || []).map((p) => {
    const m = p.meta || p;
    return { id: Number(p.id), status: String(p.status || ''), date: p.date, meta: m, s: (k) => String(m[k] === undefined || m[k] === null ? '' : m[k]) };
  });
}

module.exports = { get, withKey, ours, writeMeta, clearMeta, waiting, GATEWAYS, ALIASES, STATUSES };
