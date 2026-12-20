// Level 3 card data, as WooCommerce Stripe Gateway's get_level3_data_from_order / request_with_level3_data: for card
// payments of stores based in the US, the order's lines go to Stripe (lower card fees for business and purchasing
// cards on accounts Stripe enabled for it). Not sent when: the shop isn't in the US, the payment isn't a card, Stripe
// refused it for this account in the last day (parameter_unknown: cache level3-off:<mode>), or the lines don't add up
// to the amount (Stripe would refuse the payment request). A payment refused because of the data is sent again
// without it (intents.js), as the original does.
// Order lines come from RP Shop 0.31.0 (filter rpshop_order_lines, answered for this gateway's own orders only).
const money = require('./money.js');

const GROUP = 'rpshop-stripe';
const ZIP_RE = /^\d{5}(-\d{4})?$/;
const offKey = (mode) => 'level3-off:' + mode;

const plain = (v, n) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

// Is the payment a card? A saved card (the pay route allows only cards) or a confirmation token Stripe says is a card.
async function isCard(rp, src) {
  if (src.paymentMethod) return true;
  if (!src.confirmationToken) return false;
  const r = await require('./stripe-api.js').request(rp, 'GET', 'confirmation_tokens/' + src.confirmationToken, {}, { timeout: 10 });
  const t = r.ok && r.data && r.data.payment_method_preview;
  return !!(t && t.type === 'card');
}

// The level3 object for this order and amount (Stripe's minor units), or null.
async function build(rp, c, order, amount, currency, src) {
  try {
    if (await rp.cache.get(offKey(c.mode), GROUP)) return null;
  } catch (e) { /* try */ }
  let data = null;
  try { data = await rp.applyFilters('rpshop_order_lines', null, order.id); } catch (e) { data = null; }
  if (!data || typeof data !== 'object' || !data.store || String(data.store.country) !== 'US' || !Array.isArray(data.lines) || !data.lines.length) return null;
  if (!(await isCard(rp, src))) return null;
  const cents = (v) => money.toStripe(String(v || '0').replace(/^-/, ''), currency);
  const neg = (v) => /^-/.test(String(v || ''));
  const items = [];
  let sum = 0;
  for (const l of data.lines.slice(0, 100)) {
    const qty = Math.max(0, parseInt(l.qty, 10) || 0);
    if (!qty) return null;
    const sub = cents(l.subtotal);
    const tot = cents(l.total);
    const tx = cents(l.tax);
    if (![sub, tot, tx].every(Number.isInteger) || neg(l.subtotal) || neg(l.total) || neg(l.tax)) return null;
    // Rounded up: the discount then takes the rounding and is never below zero ($10.00 / 3 = 3.34 x 3, discount 0.02).
    const unit = Math.ceil(sub / qty);
    // Discount: what the line lost to coupons, plus the rounding of the unit price (so the line adds up exactly).
    const discount = unit * qty - tot;
    if (discount < 0) return null;
    items.push({ product_code: plain(l.product_id || l.name, 12) || 'item', product_description: plain(l.name, 26) || 'Item', unit_cost: unit, quantity: qty, tax_amount: tx, discount_amount: discount });
    sum += unit * qty - discount + tx;
  }
  // Fees (old WooCommerce fees; bank-offer discounts are negative): a positive fee is a line, a negative one a discount.
  for (const f of (Array.isArray(data.fees) ? data.fees : []).slice(0, 20)) {
    const amt = cents(f.total);
    const tx = cents(f.tax);
    if (!Number.isInteger(amt) || !Number.isInteger(tx)) return null;
    if (neg(f.total)) {
      // A negative fee's tax (negative too) counts in the discount, as the original.
      const off = amt + (neg(f.tax) ? tx : 0);
      items.push({ product_code: 'discount', product_description: plain(f.name, 26) || 'Discount', unit_cost: 0, quantity: 1, tax_amount: 0, discount_amount: off });
      sum -= off;
    } else {
      items.push({ product_code: plain(f.name, 12) || 'fee', product_description: plain(f.name, 26) || 'Fee', unit_cost: amt, quantity: 1, tax_amount: tx, discount_amount: 0 });
      sum += amt + tx;
    }
  }
  const ship = cents(data.shipping);
  const shipTax = cents(data.shipping_tax);
  if (!Number.isInteger(ship) || !Number.isInteger(shipTax)) return null;
  sum += ship + shipTax;
  // Stripe refuses Level 3 that doesn't add up to the amount: then none is sent.
  if (sum !== amount || items.length > 200) return null;
  const out = { merchant_reference: String(order.id).slice(0, 25), shipping_amount: ship + shipTax, line_items: items };
  const toZip = plain(order.s('_shipping_postcode'), 10);
  if (ZIP_RE.test(toZip)) out.shipping_address_zip = toZip;
  const fromZip = plain(data.store.postcode, 10);
  if (ZIP_RE.test(fromZip)) out.shipping_from_zip = fromZip;
  return out;
}

// Stripe refused the level3 parameter for this account: not sent again for a day.
async function refused(rp, c) {
  try { await rp.cache.set(offKey(c.mode), 1, { group: GROUP, ttl: 86400 }); } catch (e) { /* tried again next time */ }
  await rp.log('Stripe: Level 3 card data is not enabled for this account; payments go without it (checked again in a day)', 'info');
}

module.exports = { build, refused };
