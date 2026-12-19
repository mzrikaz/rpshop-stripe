// Price quotes for the express buttons (assets/express.js), kept in this browser tab only (sessionStorage; prices,
// no personal data) for 2 minutes, at most 20, so a page seen again shows its buttons at once. The shop still checks
// the total when the customer pays. window.rpssQuotes = {remember, forget, recall, lastCurrency}.
(function () {
  'use strict';
  if (window.rpssQuotes) return;
  var QUOTE_TTL = 120000;
  var QUOTE_RE = /^rpss-q\d*:/;
  function store() { try { return window.sessionStorage; } catch (e) { return null; } }
  // Old entries go before a new one is added: expired ones, then the oldest past 20.
  function prune(s) {
    var keep = [];
    for (var i = s.length - 1; i >= 0; i--) {
      var k = s.key(i);
      if (!k || !QUOTE_RE.test(k)) continue;
      var at = 0;
      try { at = Number((JSON.parse(s.getItem(k) || 'null') || {}).at) || 0; } catch (e) { at = 0; }
      if (Date.now() - at >= QUOTE_TTL) s.removeItem(k);
      else keep.push([at, k]);
    }
    keep.sort(function (a, b) { return a[0] - b[0]; });
    while (keep.length >= 20) s.removeItem(keep.shift()[1]);
  }
  function remember(key, q) {
    var s = store();
    if (!s) return;
    try {
      prune(s);
      s.setItem(key, JSON.stringify({ at: Date.now(), q: q }));
      // The store currency, so the next page's Stripe element starts with it (fewer wallet checks).
      s.setItem('rpss-currency', String(q.currency || ''));
    } catch (e) { /* full or private mode: asked each time */ }
  }
  function forget(key) { var s = store(); try { if (s) s.removeItem(key); } catch (e) { /* none */ } }
  // Only a well-formed, fresh quote comes back (the tab's storage is not trusted for shape or links).
  function recall(key) {
    var s = store();
    try {
      var v = s && JSON.parse(s.getItem(key) || 'null');
      var q = v && v.q;
      if (q && q.guest_ok && Number.isInteger(q.amount) && q.amount > 0 && Number.isInteger(q.total) && q.total > 0 && Array.isArray(q.rates) && Array.isArray(q.lines) && Array.isArray(q.countries) && Array.isArray(q.items) && /^[a-z]{3}$/.test(String(q.currency)) &&
        typeof q.terms_url === 'string' && (q.terms_url === '' || /^https?:\/\//i.test(q.terms_url)) && Date.now() - v.at < QUOTE_TTL) return q;
    } catch (e) { /* none */ }
    return null;
  }
  function lastCurrency() {
    var s = store();
    try { var c = s && s.getItem('rpss-currency'); return /^[a-z]{3}$/.test(String(c)) ? c : ''; } catch (e) { return ''; }
  }
  // Did Stripe find a wallet in this tab? '1', '0' or '' (not known yet). With a value: sets it.
  function wallet(v) {
    var s = store();
    try {
      if (v === '1' || v === '0') { if (s) s.setItem('rpss-wallet', v); return v; }
      var w = s && s.getItem('rpss-wallet');
      return w === '1' || w === '0' ? w : '';
    } catch (e) { return ''; }
  }
  window.rpssQuotes = { remember: remember, forget: forget, recall: recall, lastCurrency: lastCurrency, wallet: wallet };
})();
