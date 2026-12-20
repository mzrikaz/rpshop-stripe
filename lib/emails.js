// Failed refund emails, as WooCommerce Stripe Gateway sent them (admin and customer "failed refund"): when Stripe
// reports a refund failed (webhook refund.failed / refund.updated / charge.refund.updated / charge.refunded with status failed). Plain text, no data
// beyond the order number, amount and Stripe's reason. Once per refund: claimed first (rp.rateLimit, 30 days), and the
// ids already handled kept on the order (_rpshop_stripe_refund_failed), written after both sends were tried. The admin
// notice goes out here too, under the same claim.
const money = require('./money.js');
const orders = require('./orders.js');

const REASONS = {
  lost_or_stolen_card: 'the card was reported lost or stolen',
  expired_or_canceled_card: 'the card has expired or was cancelled',
  charge_for_pending_refund_disputed: 'the payment is being disputed',
  insufficient_funds: 'the store\'s Stripe balance was too low',
  declined: 'the bank declined it',
  merchant_request: 'it was cancelled',
  unknown: 'of an unknown reason',
};
const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const REFUND_RE = /^(re|pyr)_[A-Za-z0-9]{6,80}$/;
// Text from the shop or the shopper put in a line of an email: one line, no control characters.
const line = (v, n) => String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);
// The customer's first name only as letters, spaces, apostrophes and hyphens (no links or other text through it).
const nameOf = (v) => line(v, 40).replace(/[^\p{L}\p{M} '\-]/gu, '').trim();

async function refundFailed(rp, order, re, link) {
  if (!REFUND_RE.test(String(re.id || ''))) return;
  const sent = String((await rp.getPostMeta(order.id, '_rpshop_stripe_refund_failed')) || '').split(',');
  if (sent.includes(re.id)) return;
  // Claimed before anything is sent: two deliveries of the same failure at once can't both send.
  const claim = await rp.rateLimit('rpshop-stripe-refund-failed:' + re.id, 1, 30 * 86400);
  if (claim && claim.allowed === false) return;
  // After the claim nothing may stop the rest (a retry would find the claim used): each step logs its own failure.
  try {
    await rp.notifyAdmins('Stripe refund failed', 'Refund ' + re.id + ' on order #' + order.id + ' failed in Stripe (' + line(re.failure_reason || 'no reason given', 60) + '). The money was not returned. If the refund is recorded on the order, remove it and refund another way.', link, 'rpshop-stripe');
  } catch (e) {
    await rp.log('order #' + order.id + ': failed refund notice not shown: ' + line(e && e.message ? e.message : e, 120), 'warning');
  }
  const amount = money.fromStripe(re.amount, re.currency) + ' ' + String(re.currency || '').toUpperCase();
  const why = REASONS[String(re.failure_reason || 'unknown')] || REASONS.unknown;
  // The site's name from the request context (no options permission since 0.7.0: the plugin owns only its own and
  // WooCommerce Stripe Gateway's settings).
  const blog = line((((rp.context() || {}).site) || {}).name, 100) || 'the store';
  // The store: the site's admin address (as WooCommerce's admin emails); also the customer's reply-to.
  // admin_email is a core option: read when the core allows it; otherwise only the admin notice above tells the store.
  let admin = '';
  try { admin = String((await rp.getOption('admin_email')) || ''); } catch (e) { admin = ''; }
  if (!EMAIL_RE.test(admin)) admin = '';
  try {
    if (admin) {
      await rp.sendMail(admin, '[' + blog + '] Refund failed for order #' + order.id,
        'A refund of ' + amount + ' on order #' + order.id + ' failed in Stripe because ' + why + '.\n\n' +
        'The money was not returned to the customer. If the refund is recorded on the order, remove it and refund the customer another way.\n\n' +
        'Order: ' + link + '\nStripe refund ID: ' + re.id + '\n');
    }
  } catch (e) {
    await rp.log('order #' + order.id + ': failed refund email to the store not sent: ' + line(e && e.message ? e.message : e, 120), 'warning');
  }
  // The customer: their order's billing address.
  try {
    const to = order.s('_billing_email');
    if (EMAIL_RE.test(to)) {
      const name = nameOf(order.s('_billing_first_name'));
      await rp.sendMail(to, 'Your refund from ' + blog + ' could not be completed',
        'Hello' + (name ? ' ' + name : '') + ',\n\n' +
        'We tried to refund ' + amount + ' for your order #' + order.id + ', but the refund did not go through because ' + why + '.\n\n' +
        'We will be in touch to return the money another way.' + (admin ? ' You can reply to this email with any questions.' : '') + '\n\n' + blog + '\n', admin || undefined);
    }
  } catch (e) {
    await rp.log('order #' + order.id + ': failed refund email to the customer not sent: ' + line(e && e.message ? e.message : e, 120), 'warning');
  }
  await orders.writeMeta(rp, order.id, { _rpshop_stripe_refund_failed: sent.filter(Boolean).concat(re.id).slice(-10).join(',') });
}

module.exports = { refundFailed };
