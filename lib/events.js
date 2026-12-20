// Missed webhooks, as WooCommerce Stripe Gateway 11.3's event reconciler: once an hour (from the hourly job) Stripe's
// events that failed to be delivered (GET /v1/events?delivery_success=false) since the last run are handled as the
// webhook would (webhook.dispatch, replay). Handling is safe to repeat: RP Shop ignores payments, refunds, disputes and
// reviews it already knows. Only the types this plugin's webhook asks for; at most 25 events a run, oldest first;
// events under 10 minutes old wait (Stripe is still retrying them).
// The listing cursor (the last event handled) is kept per mode in the own option rpshop_stripe_events_cursor
// ({test, live}; written at most once a run, from the job only), as the original keeps it in an option: an object
// cache can be lost on a restart, which would skip what failed meanwhile. Without one it starts at the newest event.
// An event that keeps failing (3 runs) is reported to the admins and passed, so it can't hold back the ones after it.
// Works on a local address too: events Stripe could not deliver there are fetched here.
const settings = require('./settings.js');
const api = require('./stripe-api.js');
const { asObject } = require('./php.js');

const GROUP = 'rpshop-stripe';
const OPTION = 'rpshop_stripe_events_cursor';
const MAX = 25;
const MIN_AGE = 600;
const TRIES = 3;
const EVT_RE = /^evt_[A-Za-z0-9]{6,80}$/;

async function getCursor(rp, mode) {
  const o = asObject(await rp.getOption(OPTION)) || {};
  const v = String(o[mode] || '');
  return EVT_RE.test(v) ? v : '';
}
async function setCursor(rp, mode, id) {
  if (!EVT_RE.test(String(id || ''))) return;
  const o = asObject(await rp.getOption(OPTION)) || {};
  if (o[mode] === id) return;
  const next = { test: EVT_RE.test(String(o.test || '')) ? o.test : '', live: EVT_RE.test(String(o.live || '')) ? o.live : '' };
  next[mode] = id;
  await rp.updateOption(OPTION, next);
}

// The newest event made before `until` becomes the cursor (nothing older is handled).
async function startAtNewest(rp, mode, until) {
  const r = await api.request(rp, 'GET', 'events', { limit: 1, created: { lte: until } }, { timeout: 10 });
  const id = r.ok && Array.isArray(r.data.data) && r.data.data[0] ? String(r.data.data[0].id || '') : '';
  if (EVT_RE.test(id)) await setCursor(rp, mode, id);
}

// How many runs this event failed in (cache, 7 days): past TRIES it is reported and passed.
async function failedBefore(rp, id) {
  let n = 0;
  try { n = Number(await rp.cache.get('evt-fail:' + id, GROUP)) || 0; } catch (e) { n = 0; }
  try { await rp.cache.set('evt-fail:' + id, n + 1, { group: GROUP, ttl: 7 * 86400 }); } catch (e) { /* counted again next run */ }
  return n + 1;
}

async function run(rp) {
  const c = await settings.load(rp);
  if (!c.enabled || !c.ready) return;
  // One run at a time per mode (overlapping job runs).
  const rl = await rp.rateLimit('rpshop-stripe-events:' + c.mode, 1, 300);
  if (rl && rl.allowed === false) return;
  const types = require('./settings-screen.js').EVENTS;
  const until = Math.floor(Date.now() / 1000) - MIN_AGE;
  let cursor = await getCursor(rp, c.mode);
  if (!cursor) return startAtNewest(rp, c.mode, Math.floor(Date.now() / 1000));
  const r = await api.request(rp, 'GET', 'events', { delivery_success: false, ending_before: cursor, created: { lte: until }, limit: MAX }, { timeout: 15 });
  if (!r.ok) {
    // The cursor's event is gone (over 30 days): start again at the newest old-enough event.
    if (r.error && r.error.code === 'resource_missing') await startAtNewest(rp, c.mode, until);
    return;
  }
  const list = Array.isArray(r.data.data) ? r.data.data : [];
  if (!list.length) return startAtNewest(rp, c.mode, until);
  const { dispatch } = require('./webhook.js');
  let handled = 0;
  // Stripe lists newest first: handled oldest first (a review opens before it closes). Bounded: MAX per run.
  for (const ev of list.slice().reverse()) {
    if (!ev || !EVT_RE.test(String(ev.id))) continue;
    const usable = ev.data && ev.data.object && typeof ev.type === 'string' && !!ev.livemode === (c.mode === 'live');
    if (usable && types.includes(ev.type)) {
      try {
        await dispatch(rp, c.mode, ev, { replay: true });
        handled++;
      } catch (e) {
        const n = await failedBefore(rp, ev.id);
        await rp.log('Stripe missed event ' + ev.id + ' (' + ev.type.slice(0, 40) + ') not handled (try ' + n + '): ' + String((e && e.message) || e).slice(0, 150), 'warning');
        // Tried again next run (the cursor stays before it), unless it keeps failing.
        if (n < TRIES) break;
        await rp.notifyAdmins('Stripe update not applied', 'Stripe event ' + ev.id + ' (' + ev.type.slice(0, 40) + ') could not be applied after several tries and was passed. Check the payment it concerns in your Stripe dashboard.', '', 'rpshop-stripe');
      }
    }
    cursor = ev.id;
  }
  await setCursor(rp, c.mode, cursor);
  if (handled) await rp.log('Stripe: ' + handled + ' missed webhook event(s) handled from Stripe\'s list', 'info');
}

module.exports = { run };
