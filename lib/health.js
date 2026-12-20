// Store health, as WooCommerce Stripe Gateway's webhook monitor, account status and admin notices:
// - webhook state per mode, in the object cache (key webhook-state, 29 days, under the cache's 30-day maximum; an option write would empty the page
//   cache): when monitoring began, the last webhook handled, the last verified one that failed and why, and apart from
//   those the last post refused for its signature (may not be Stripe's: anyone can post to the address).
//   statusMessage() words it as the old plugin did (4 cases), plus a line for refused posts.
// - account(): the Stripe account's requirements (GET /v1/account, 5 s), cached a day per mode (an error 15 minutes).
// - daily(): once a day from the hourly job: tells the admins (notifyAdmins, each at most once a day) when Stripe needs
//   account details, the webhook is missing, disabled, points elsewhere or lacks events, or webhooks keep failing.
// - outage(): Stripe unreachable (no answer or 5xx): a notice at most every 6 hours; never on a local address.
// Nothing here runs on visitor pages except record() inside the webhook route.
const settings = require('./settings.js');

const SLUG = 'rpshop-stripe';
const GROUP = 'rpshop-stripe';
const KEY = 'webhook-state';
const REASONS = {
  signature: 'the webhook was not signed with the expected signing secret',
  timestamp: 'the time in the webhook differed more than five minutes from the site time',
  mode: 'the webhook was for the other mode (test or live)',
  unreadable: 'the webhook could not be read',
  handler: 'an update in it could not be applied yet (Stripe sends it again)',
};
const REFUSED = ['signature', 'timestamp'];
const MODES = ['test', 'live'];
const DAY = 86400;
const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const when = (s) => (s ? new Date(s * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '');
const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
const settingsLink = (rp) => rp.adminUrl('page?page=rp-shop-settings&tab=payments&section=stripe');

// A local or private address: Stripe can't reach it (no webhook, no outage notices there).
function isLocal(rp) {
  const m = /^https?:\/\/([^/:]+)/i.exec(home(rp));
  const host = m ? m[1].toLowerCase() : '';
  return !host || host === 'localhost' || /\.(local|test|localhost)$/.test(host) || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/.test(host) || !host.includes('.');
}

async function state(rp) {
  let o = null;
  try { o = await rp.cache.get(KEY, GROUP); } catch (e) { o = null; }
  const out = {};
  for (const m of MODES) {
    const v = o && typeof o === 'object' && o[m] && typeof o[m] === 'object' ? o[m] : {};
    out[m] = {
      began: n(v.began), success: n(v.success), failure: n(v.failure), error: REASONS[v.error] ? String(v.error) : '',
      refused: n(v.refused), refusedWhy: REFUSED.includes(v.refusedWhy) ? String(v.refusedWhy) : '',
    };
  }
  return out;
}

// ok: handled; reason: a REASONS key. Signature and time refusals are kept apart (they may not be Stripe's).
// Written at most once a minute per outcome.
async function record(rp, mode, ok, reason) {
  if (!MODES.includes(mode)) return;
  try {
    const s = await state(rp);
    const m = s[mode];
    const now = Math.floor(Date.now() / 1000);
    if (!m.began) m.began = now;
    if (ok) {
      if (m.success > m.failure && now - m.success < 60) return;
      m.success = now;
    } else if (REFUSED.includes(reason)) {
      if (now - m.refused < 60 && m.refusedWhy === reason) return;
      m.refused = now;
      m.refusedWhy = reason;
    } else {
      const why = REASONS[reason] ? reason : 'unreadable';
      if (m.failure >= m.success && m.error === why && now - m.failure < 60) return;
      m.failure = now;
      m.error = why;
    }
    // 29 days: under the core cache's 30-day limit (90 was refused without an error before 0.7.1). Each webhook renews it.
    await rp.cache.set(KEY, s, { group: GROUP, ttl: 29 * DAY });
  } catch (e) { /* monitoring only */ }
}

// 1 latest handled, 2 none yet, 3 failing after a success, 4 failing, never handled.
const code = (m) => (m.success > m.failure ? 1 : !m.success && !m.failure ? 2 : m.success ? 3 : 4);
// Refused posts since the last handled webhook, in the last day, and nothing handled for a day: worth a look (a wrong
// signing secret looks like this; so do stray posts, hence the careful wording).
const refusedOnly = (m, now) => m.refused > m.success && now - m.refused < DAY && now - m.success > DAY;

async function statusMessage(rp, mode) {
  const m = (await state(rp))[mode];
  const kind = mode === 'live' ? 'live' : 'test';
  let out;
  switch (code(m)) {
    case 1: out = 'The most recent ' + kind + ' webhook, at ' + when(m.success) + ', was handled.'; break;
    case 2: out = 'No ' + kind + ' webhooks have been received' + (m.began ? ' since monitoring began at ' + when(m.began) : ' in the last 29 days') + '.'; break;
    case 3: out = 'Warning: the most recent ' + kind + ' webhook, at ' + when(m.failure) + ', could not be handled: ' + REASONS[m.error || 'unreadable'] + '. (The last one handled was at ' + when(m.success) + '.)'; break;
    default: out = 'Warning: the most recent ' + kind + ' webhook, at ' + when(m.failure) + ', could not be handled: ' + REASONS[m.error || 'unreadable'] + '. (None has been handled' + (m.began ? ' since monitoring began at ' + when(m.began) : '') + '.)';
  }
  if (m.refused > m.success) out += ' A post to the webhook address at ' + when(m.refused) + ' was refused: ' + REASONS[m.refusedWhy || 'signature'] + ' (it may not have come from Stripe; if it did, set the webhook up again).';
  return out;
}

// The account's state, cached a day per mode (an error 15 minutes). force: read now (the daily check).
async function account(rp, force) {
  const c = await settings.load(rp);
  if (!c.secret) return null;
  const key = 'account:' + c.mode;
  if (!force) {
    try {
      const hit = await rp.cache.get(key, GROUP);
      if (hit && typeof hit === 'object' && hit.at) return hit;
    } catch (e) { /* read it */ }
    // Stripe not answering: no wait here (the settings screen would hang).
    if (await inOutage(rp)) return { at: Math.floor(Date.now() / 1000), error: 'Stripe did not answer recently' };
  }
  const r = await require('./stripe-api.js').request(rp, 'GET', 'account', {}, { timeout: 5 });
  let out;
  if (!r.ok) {
    out = { at: Math.floor(Date.now() / 1000), error: String(r.error.message || r.error.code || 'not readable').slice(0, 200) };
  } else {
    const a = r.data || {};
    const q = a.requirements || {};
    const list = (x) => (Array.isArray(x) ? x.length : 0);
    out = {
      at: Math.floor(Date.now() / 1000),
      id: String(a.id || '').slice(0, 40),
      country: String(a.country || '').slice(0, 2),
      currency: String(a.default_currency || '').toUpperCase().slice(0, 3),
      charges_enabled: a.charges_enabled !== false,
      payouts_enabled: a.payouts_enabled !== false,
      currently_due: list(q.currently_due),
      past_due: list(q.past_due),
      eventually_due: list(q.eventually_due),
      deadline: n(q.current_deadline),
      disabled_reason: String(q.disabled_reason || '').slice(0, 60),
    };
  }
  try { await rp.cache.set(key, out, { group: GROUP, ttl: out.error ? 900 : DAY }); } catch (e) { /* read again next time */ }
  return out;
}

// One line for the settings screen and the status tool.
function accountLine(a) {
  if (!a) return 'Stripe account: not connected (no secret key for this mode).';
  if (a.error) return 'Stripe account: could not be checked (' + a.error + ').';
  if (a.disabled_reason) return 'Stripe account: paused by Stripe (' + a.disabled_reason + '). Open your Stripe dashboard to fix it.';
  if (a.past_due) return 'Stripe account: details are overdue (' + a.past_due + '). Payments or payouts may stop: update them in your Stripe dashboard.';
  if (a.currently_due) return 'Stripe account: Stripe asks for details (' + a.currently_due + ')' + (a.deadline ? ' by ' + when(a.deadline).slice(0, 10) : '') + '.';
  return 'Stripe account ' + a.id + ' (' + a.country + ', ' + a.currency + '): ready' + (a.charges_enabled ? '' : ', but payments are off') + (a.payouts_enabled ? '' : ', payouts are off') + '.';
}

// At most once per key and period (rate limit as the claim: two runs can't both tell).
async function once(rp, key, seconds) {
  const r = await rp.rateLimit('rpshop-stripe-health:' + key, 1, seconds);
  return !(r && r.allowed === false);
}

async function daily(rp) {
  const c = await settings.load(rp);
  if (!c.enabled || !c.ready) return;
  if (!(await once(rp, 'daily:' + c.mode, DAY - 600))) return;
  const link = settingsLink(rp);
  const tell = async (key, title, text) => { if (await once(rp, key + ':' + c.mode, DAY - 600)) await rp.notifyAdmins(title, text, link, SLUG); };
  // 1. The account.
  const a = await account(rp, true);
  if (a && !a.error && (a.disabled_reason || a.past_due || a.currently_due)) await tell('account', 'Stripe needs your attention', accountLine(a));
  // 2. The webhook (a local address can't get webhooks: nothing to say there).
  if (isLocal(rp)) return;
  const api = require('./stripe-api.js');
  const id = String(c.webhook_ids[c.mode] || '').replace(/[^A-Za-z0-9_]/g, '');
  const setUp = 'Tick "Set up the webhook now" in Shop › Settings › Payments › Stripe and save.';
  if (!c.webhook_secrets[c.mode]) {
    await tell('webhook-none', 'Stripe webhook not set up', 'Stripe can\'t tell the store about vouchers, refunds, disputes and fraud reviews made outside checkout. ' + setUp);
  } else if (id) {
    const r = await api.request(rp, 'GET', 'webhook_endpoints/' + id, {}, { timeout: 10 });
    const want = home(rp) + require('./webhook.js').PATH.slice(1);
    const events = Array.isArray(r.ok && r.data.enabled_events) ? r.data.enabled_events.map(String) : [];
    const missing = r.ok && !events.includes('*') ? require('./settings-screen.js').EVENTS.filter((x) => !events.includes(x)) : [];
    if (!r.ok && r.status === 404) await tell('webhook-missing', 'Stripe webhook missing', 'The ' + c.mode + ' webhook saved in your settings no longer exists in your Stripe account, so updates from Stripe are not received. ' + setUp);
    else if (r.ok && r.data.status === 'disabled') await tell('webhook-disabled', 'Stripe webhook turned off', 'The ' + c.mode + ' webhook is turned off in your Stripe account (Developers › Webhooks). Turn it on, or set it up again: ' + setUp);
    else if (r.ok && String(r.data.url || '') !== want) await tell('webhook-url', 'Stripe webhook points elsewhere', 'The ' + c.mode + ' webhook sends to ' + String(r.data.url || '').slice(0, 200) + ' instead of ' + want + '. ' + setUp);
    else if (missing.length) await tell('webhook-events', 'Stripe webhook needs updating', 'The ' + c.mode + ' webhook does not send ' + missing.slice(0, 4).join(', ') + (missing.length > 4 ? ' and more' : '') + ', which this version uses (for example failed refunds and fraud reviews). ' + setUp);
  }
  // 3. Webhooks failing, or only refused posts for a day.
  const m = (await state(rp))[c.mode];
  const now = Math.floor(Date.now() / 1000);
  if (code(m) >= 3 || refusedOnly(m, now)) await tell('webhook-failing', 'Stripe webhooks failing', await statusMessage(rp, c.mode));
}

// Stripe unreachable (called by stripe-api.js on no answer or a 5xx). Marked 10 minutes; admins told every 6 hours.
async function outage(rp) {
  try {
    await rp.cache.set('outage', Math.floor(Date.now() / 1000), { group: GROUP, ttl: 600 });
    if (isLocal(rp)) return;
    if (await once(rp, 'outage', 6 * 3600)) await rp.notifyAdmins('Stripe is unreachable', 'Stripe did not answer the store. Payments and refunds may not go through until the connection is back. This clears by itself.', settingsLink(rp), SLUG);
  } catch (e) { /* notices only */ }
}
async function inOutage(rp) {
  try { return !!(await rp.cache.get('outage', GROUP)); } catch (e) { return false; }
}

module.exports = { record, state, statusMessage, account, accountLine, daily, outage, inOutage, isLocal, REASONS };
