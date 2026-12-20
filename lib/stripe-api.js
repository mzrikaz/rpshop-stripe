// Stripe REST calls (https://api.stripe.com/v1/...), form-encoded as Stripe expects. The only place a secret key is
// used. Returns {ok, status, data} or {ok: false, status, error: {type, code, decline_code, message, payment_intent?}}.
// status 0 = no answer (network, timeout): the outcome is unknown.
const settings = require('./settings.js');

const BASE = 'https://api.stripe.com/v1/';
// Pinned so answers and webhook payloads keep one shape (endpoints this plugin creates use the same version).
const API_VERSION = '2025-03-31.basil';
const VERSION = '0.7.0';
const PATH_RE = /^[a-z_]+(\/[A-Za-z0-9_]+){0,4}(\?[A-Za-z0-9_.%\[\]=&-]{0,1000})?$/;

// {a: 1, b: {c: 'x'}, d: ['p', 'q']} -> a=1&b[c]=x&d[0]=p&d[1]=q. undefined/null skipped, booleans as true/false.
function encode(params, prefix, out) {
  out = out || [];
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null) continue;
    const key = prefix ? prefix + '[' + k + ']' : k;
    if (Array.isArray(v)) v.forEach((x, i) => (x && typeof x === 'object' ? encode(x, key + '[' + i + ']', out) : out.push(encodeURIComponent(key + '[' + i + ']') + '=' + encodeURIComponent(String(x)))));
    else if (typeof v === 'object') encode(v, key, out);
    else out.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(v)));
  }
  return out.join('&');
}

// o: {mode: 'test'|'live' (default: the settings' mode), idempotencyKey, timeout, secret (a key being checked before
// it is saved: settings-screen.js only)}
async function request(rp, method, path, params, o = {}) {
  if (!PATH_RE.test(path)) throw new Error('bad Stripe path');
  const c = await settings.load(rp);
  const key = o.secret || (o.mode && o.mode !== c.mode ? c.secrets[o.mode] : c.secret);
  if (!key) return { ok: false, status: 0, error: { type: 'setup', code: 'no_key', message: 'Stripe is not set up (no secret key for ' + (o.mode || c.mode) + ' mode).' } };
  const headers = {
    Authorization: 'Bearer ' + key,
    'Stripe-Version': API_VERSION,
    'User-Agent': 'RPShopStripe/' + VERSION + ' (RustPress)',
  };
  let url = BASE + path;
  let body = null;
  if (method === 'GET' || method === 'DELETE') {
    const q = encode(params);
    if (q) url += (url.includes('?') ? '&' : '?') + q;
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = encode(params);
  }
  if (o.idempotencyKey) headers['Idempotency-Key'] = String(o.idempotencyKey).slice(0, 255);
  let r;
  try {
    r = await rp.http(method, url, { headers, body, timeout: o.timeout || 20 });
  } catch (e) {
    await rp.log('Stripe ' + method + ' ' + path.split('?')[0] + ': no answer (' + String((e && e.message) || e).slice(0, 120) + ')', 'warning');
    await require('./health.js').outage(rp);
    return { ok: false, status: 0, error: { type: 'network', code: 'no_answer', message: 'Stripe did not answer.' } };
  }
  const status = Number(r && r.status) || 0;
  let data = r && r.json;
  if (!data && r && typeof r.body === 'string') { try { data = JSON.parse(r.body); } catch (e) { data = null; } }
  if (c.logging) await rp.log('Stripe ' + method + ' ' + path.split('?')[0] + ': ' + status + (data && data.id ? ' ' + String(data.id).slice(0, 40) : ''), 'info');
  if (status >= 200 && status < 300 && data && typeof data === 'object') return { ok: true, status, data };
  // Success with a body that can't be read: Stripe may have done it, so the outcome is unknown.
  if (status >= 200 && status < 300) return { ok: false, status: 0, error: { type: 'network', code: 'bad_answer', message: 'Stripe sent an unreadable answer.' } };
  const err = (data && data.error) || {};
  const error = {
    type: String(err.type || (status ? 'api_error' : 'network')).slice(0, 40),
    code: String(err.code || '').slice(0, 60),
    decline_code: String(err.decline_code || '').slice(0, 60),
    // The parameter Stripe objected to (Level 3: 'level3'), when it names one.
    param: String(err.param || '').slice(0, 80),
    message: String(err.message || (status ? 'Stripe returned an error (' + status + ').' : 'Stripe did not answer.')).slice(0, 300),
    payment_intent: err.payment_intent && typeof err.payment_intent === 'object' ? err.payment_intent : null,
  };
  if (status === 0 || status >= 500) {
    await rp.log('Stripe ' + method + ' ' + path.split('?')[0] + ' failed: ' + status + ' ' + error.type, 'warning');
    await require('./health.js').outage(rp);
  }
  return { ok: false, status, error };
}

// Unknown outcome: no answer, a server error, or an idempotency conflict still in progress.
const unknown = (r) => !r.ok && (r.status === 0 || r.status >= 500 || r.status === 409);

module.exports = { request, encode, unknown, API_VERSION };
