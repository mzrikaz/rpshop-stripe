// Order reconciliation (the old plugin's "order check"): webhooks can be missed (the site was down, an endpoint was
// changed). Every hour, orders of this gateway still pending (or on hold waiting for Stripe), placed in the last 3 days
// and with a Stripe intent, are checked against Stripe and their real state reported to RP Shop (which ignores
// anything it already knows). Intents made in the last 10 minutes are left alone (the customer may still be paying).
// At most 20 Stripe reads per run.
const settings = require('./settings.js');
const orders = require('./orders.js');
const intents = require('./intents.js');

const SLUG = 'rpshop-stripe';
const HOOK = 'rpshop_stripe_reconcile';
const BATCH = 20;
const SCAN = 50;
// States worth reporting (the customer is no longer on the payment page for these).
const REPORT = ['succeeded', 'requires_capture', 'processing', 'canceled', 'requires_action'];

const day = (t) => new Date(t).toISOString().slice(0, 10);

async function run(rp) {
  const by = (rp.context() || {}).fired_by;
  if (by && by !== SLUG) return;
  const c = await settings.load(rp);
  if (!c.ready) return;
  // Once a day: account, webhook and failing-webhook checks (health.js). Never stops the order check.
  try { await require('./health.js').daily(rp); } catch (e) { await rp.log('Stripe health check failed: ' + String((e && e.message) || e).slice(0, 150), 'warning'); }
  // Events Stripe could not deliver (missed webhooks: refunds, disputes, reviews too). Never stops the order check.
  try { await require('./events.js').run(rp); } catch (e) { await rp.log('Stripe missed-events check failed: ' + String((e && e.message) || e).slice(0, 150), 'warning'); }
  const now = Date.now();
  let list = [];
  try {
    list = await orders.waiting(rp, day(now - 3 * 86400000), day(now + 86400000), SCAN);
  } catch (e) {
    await rp.log('Stripe order check: orders not readable: ' + String((e && e.message) || e).slice(0, 150), 'warning');
    return;
  }
  // On hold for another reason (staff, a dispute, a wrong amount) is not Stripe's to settle.
  const due = list.filter((o) => o.status === 'wc-pending' || o.s('_rps_awaiting_gateway') === 'yes').slice(0, BATCH);
  let fixed = 0;
  // Bounded: at most BATCH orders, one Stripe read each (a scheduled job, never a visitor's request).
  for (const order of due) {
    const pi = await intents.retrieve(rp, order.s('_stripe_intent_id'));
    if (!pi || !(await intents.belongs(rp, pi, order))) continue;
    // Made in the last 10 minutes, or older than 3 days: not this run's.
    const age = now / 1000 - Number(pi.created || 0);
    if (!(age >= 600 && age <= 3 * 86400)) continue;
    // Pending orders whose payment simply wasn't finished stay as they are (the customer may come back).
    if (!REPORT.includes(pi.status) && !(pi.status === 'requires_payment_method' && pi.last_payment_error)) continue;
    const before = order.status;
    const outcome = await intents.report(rp, order, pi);
    if (['paid', 'authorized', 'failed'].includes(outcome) || (outcome === 'pending' && before === 'wc-pending')) fixed++;
  }
  if (fixed) await rp.log('Stripe order check: ' + fixed + ' order(s) brought up to date from Stripe', 'info');
}

// Hourly while the plugin is on; also made sure of (once a day) on admin pages, for sites updated without activation.
async function ensure(rp) {
  try {
    if (await rp.cache.get('reconcile-scheduled', 'rpshop-stripe')) return;
    if (!(await rp.nextScheduled(HOOK))) await rp.scheduleEvent(Date.now() / 1000 + 300, 'hourly', HOOK);
    await rp.cache.set('reconcile-scheduled', 1, { group: 'rpshop-stripe', ttl: 86400 });
  } catch (e) { /* tried again on the next admin page */ }
}

function register(rp) {
  rp.addAction(HOOK, () => run(rp));
  rp.onActivate(() => ensure(rp));
  rp.onDeactivate(async () => {
    await rp.clearScheduledHook(HOOK);
    try { await rp.cache.delete('reconcile-scheduled', 'rpshop-stripe'); } catch (e) { /* expires in a day */ }
  });
  rp.addAction('admin_init', () => ensure(rp));
}

module.exports = { register, run, HOOK };
