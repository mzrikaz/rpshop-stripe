// Express buttons (Apple Pay, Google Pay, Link...) on product, cart and checkout pages (lib/express-assets.js puts
// window.rpssExpress here). Prices, shipping and tax come from the shop (POST quote); the wallet gives the address,
// email and phone; the payment is a confirmation token sent with them to POST pay, which makes the order and pays it.
// Buttons go into RP Shop's <div data-rps-express="product|cart|checkout">, or next to the buy form, the cart total
// or the checkout form when a theme's template has no such spot. Works with Turbo (themes that change pages without a
// reload): set up again on every turbo:load, torn down before the page is replaced.
(function () {
  'use strict';
  var cfg = window.rpssExpress;
  if (!cfg || !window.fetch || window.rpssExpressLoaded) return;
  window.rpssExpressLoaded = true;
  var stripe = null;
  var teardown = null;
  // Fields whose change can change the price (other typing on the checkout doesn't ask the shop again).
  var PRICED = /^(qty_\d+|quantity|variation_id|attribute_.+|coupon_code)$/;

  // Quote cache (assets/express-cache.js). Looked up on each use: on a Turbo visit it may run after this file.
  // Without it every visit simply asks the shop.
  var NOOP = { remember: function () {}, forget: function () {}, recall: function () { return null; }, lastCurrency: function () { return ''; }, wallet: function () { return ''; } };
  function C() { return window.rpssQuotes || NOOP; }
  function remember(key, q) { C().remember(key, q); }
  function forget(key) { C().forget(key); }
  function recall(key) { return C().recall(key); }
  function lastCurrency() { return C().lastCurrency(); }

  function attemptId() {
    var b = new Uint8Array(16);
    window.crypto.getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }
  function post(url, body) {
    return window.fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return { error: cfg.text.unexpected }; });
    });
  }
  function el(tag, cls, txt) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt) n.textContent = txt;
    return n;
  }

  // Which page this is, from what it shows (a Turbo visit keeps the first page's rpssExpress).
  // Forms in a dialog (a theme's cart drawer kept across pages) are never the page's own.
  function first(sel) {
    var list = document.querySelectorAll(sel);
    for (var i = 0; i < list.length; i++) if (!list[i].closest('dialog')) return list[i];
    return null;
  }
  function detect() {
    var buyForm = first('form.rps-buy');
    if (buyForm) return cfg.where.product ? { page: 'product', source: buyForm } : null;
    var checkoutForm = document.getElementById('rps-checkout');
    if (checkoutForm) return cfg.where.checkout && !document.querySelector('form.rpss-form') ? { page: 'checkout', source: checkoutForm } : null;
    var cartForm = first('form.rps-cart-form');
    // A cart with a product that can't be bought goes through the cart page first: no buttons set up.
    if (cartForm && cfg.where.cart && !document.querySelector('.rps-cart-out')) return { page: 'cart', source: cartForm };
    return null;
  }

  function placeBox(page, source) {
    var scope = source.closest('.rps-cart, .rps-wrap, .rps-product-summary, main') || document;
    var box = scope.querySelector('[data-rps-express="' + page + '"]');
    if (box) return box;
    box = el('div', 'rps-express');
    box.hidden = true;
    // Marked like RP Shop's own spot, so a second start (DOMContentLoaded then turbo:load) finds it, not a new one.
    box.setAttribute('data-rps-express', page);
    // Made here (the theme has no spot): removed again before Turbo keeps a copy of the page.
    box.setAttribute('data-rpss-fallback', '1');
    var totals = page === 'cart' ? scope.querySelector('.rps-cart-totals') : null;
    if (page === 'checkout') source.parentNode.insertBefore(box, source);
    else if (totals) totals.appendChild(box);
    else source.parentNode.insertBefore(box, source.nextSibling);
    return box;
  }

  function init() {
    // Buttons whose page part is gone without a Turbo event (replaced by a script): let go of them.
    if (teardown && held && !document.contains(held.box)) teardown();
    var found = detect();
    if (!found || typeof window.Stripe !== 'function') return;
    var page = found.page;
    var source = found.source;
    var box = placeBox(page, source);
    if (box.getAttribute('data-rpss-init') === '1') return;
    box.setAttribute('data-rpss-init', '1');
    box.classList.add('rpss-x');
    // Shown but invisible while Stripe works out which wallets this browser has (an element under display:none may
    // not render); visible once there is a wallet and a price.
    box.classList.add('rpss-x-wait');
    box.hidden = false;
    while (box.firstChild) box.removeChild(box.firstChild);
    var mountEl = el('div', 'rpss-x-mount');
    var termsEl = el('p', 'rpss-x-terms');
    termsEl.hidden = true;
    // Always in the page and only its text changes, so screen readers announce it.
    var statusEl = el('p', 'rpss-x-status rps-error');
    statusEl.setAttribute('role', 'alert');
    box.appendChild(mountEl);
    box.appendChild(termsEl);
    box.appendChild(statusEl);
    if (page === 'checkout') {
      var or = el('p', 'rpss-x-or');
      or.appendChild(el('span', '', cfg.text.or));
      box.appendChild(or);
    }

    if (!stripe) stripe = window.Stripe(cfg.pk, { locale: cfg.locale || 'auto' });
    var elements = null;
    var express = null;
    var available = false;
    var quote = null; // the last quote for what is on the page (no address yet)
    var current = null; // the quote for the wallet's address and rate, while the wallet is open
    var address = null;
    var busy = false;
    var done = false; // an order was made: further tries happen on its payment page
    var open = false; // the wallet sheet is open: page quotes must not change its amount
    var timer = 0;
    var seq = 0;

    function say(t, link) {
      statusEl.textContent = t || '';
      if (link) {
        statusEl.appendChild(document.createTextNode(' '));
        var a = el('a', '', cfg.text.pay_page);
        a.href = link;
        statusEl.appendChild(a);
      }
    }
    // Never display:none (the element keeps running): out of sight and taking no room instead.
    function show(on) {
      // "Updating the price" goes with the buttons: no buttons, no such message.
      if (!on && statusEl.textContent === cfg.text.updating) say('');
      box.classList.toggle('rpss-x-wait', !((on && available) || !!statusEl.textContent));
    }

    // What would be bought: [{id, qty}], or null (no option chosen, nothing to buy).
    function items() {
      var out = [];
      if (page === 'product') {
        var v = source.querySelector('[name="variation_id"]');
        var idEl = source.querySelector('[name="product_id"], [name="add-to-cart"]');
        if (source.hasAttribute('data-rps-options') && !(v && v.value)) return null;
        var id = v && v.value ? v.value : idEl && idEl.value;
        var q = source.querySelector('[name="quantity"]');
        out.push({ id: parseInt(id, 10), qty: parseInt(q ? q.value : '1', 10) || 1 });
      } else {
        // A cart with a product that can't be bought goes through the cart page first.
        if (page === 'cart' && document.querySelector('.rps-cart-out')) return null;
        Array.prototype.forEach.call(source.querySelectorAll('[name^="qty_"]'), function (i) {
          var n = parseInt(i.value, 10);
          var m = /^qty_(\d+)$/.exec(i.name);
          if (m && n > 0) out.push({ id: parseInt(m[1], 10), qty: n });
        });
      }
      out = out.filter(function (x) { return x.id > 0 && x.qty > 0; });
      return out.length ? out : null;
    }
    // Express pays the full price: on the checkout a coupon means the normal checkout.
    function couponUsed() {
      var c = page === 'checkout' && source.querySelector('[name="coupon_code"]');
      return !!(c && String(c.value || '').trim());
    }
    function fromCart() {
      if (page === 'cart') return true;
      var c = page === 'checkout' && source.querySelector('[name="rps_cart"]');
      return !!(c && c.value === '1');
    }
    // Every ask about one wallet session uses the items its first quote was for.
    function ask(its, addr, rate) {
      return post(cfg.quote_url, { where: page, items: its, address: addr || {}, shipping_method: rate || '' }).then(function (q) {
        if (q && !q.error) q.items = its;
        return q;
      });
    }
    // A wallet needs at least one shipping choice: a store without shipping charges none.
    function rates(q) {
      return q.rates.length ? q.rates : [{ id: 'none', displayName: address ? cfg.text.no_shipping : cfg.text.shipping_later, amount: 0 }];
    }
    function terms(q) {
      while (termsEl.firstChild) termsEl.removeChild(termsEl.firstChild);
      var parts = String(cfg.text.terms).split('%s');
      if (!q.terms_url || parts.length !== 2) { termsEl.hidden = true; return; }
      termsEl.appendChild(document.createTextNode(parts[0]));
      var a = el('a', '', cfg.text.terms_link);
      a.href = q.terms_url;
      termsEl.appendChild(a);
      termsEl.appendChild(document.createTextNode(parts[1]));
      termsEl.hidden = false;
    }
    function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

    // The page changed (option, quantity, coupon): a new quote, the buttons follow.
    // A quote seen in the last 2 minutes for the same items is shown at once, and asked again behind it. The price
    // is checked by the shop when the shopper pays (a changed total is refused, never charged).
    function apply(q) {
      // Stripe first: if it refuses the values, this quote is never offered (the caller drops it).
      elements.update({ amount: q.amount, currency: q.currency });
      currencyKnown = true;
      quote = q;
      terms(q);
      if (statusEl.textContent === cfg.text.updating) say('');
      show(true);
    }
    // The q1 part changes when a quote's shape changes, so older saved quotes are never read.
    function keyOf(it) { return 'rpss-q1:' + page + ':' + JSON.stringify(it); }
    function refresh() {
      if (busy || done || open || !available) return;
      var it = items();
      // The quote started with the page (below) is used once, by the first refresh, and only for the same items.
      var first = early;
      early = null;
      if (!it || couponUsed()) { drop(); return; }
      var key = keyOf(it);
      var mine = ++seq;
      var hit = recall(key);
      if (hit) {
        try { apply(hit); } catch (e) { forget(key); hit = null; drop(); }
      }
      var pending = first && same(first.items, it) ? first.promise : ask(it, null, '');
      pending.then(function (q) {
        if (mine !== seq || busy || open) return;
        if (!q || q.error || !q.amount || !q.guest_ok) { forget(key); drop(); return; }
        remember(key, q);
        try { apply(q); } catch (e) { forget(key); drop(); }
      }).catch(function () {
        // A late failure never touches a newer price or an open wallet sheet.
        if (mine !== seq || busy || open || done) return;
        if (!hit) drop();
      });
    }
    // No usable price: nothing to click, and no terms line without buttons.
    function drop() {
      quote = null;
      termsEl.hidden = true;
      // An old message goes with the buttons (none can be used now); the pay-page link after an order stays.
      if (!done) say('');
      show(false);
    }
    function later(ev) {
      if (ev && ev.target && ev.target.name && !PRICED.test(ev.target.name)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 350);
    }

    // The shop is asked for the price while Stripe checks the wallets (both take a moment), not one after the other.
    var early = null;
    var it0 = items();
    // Skipped in a tab where Stripe already found no wallet (no point asking the shop for every view then).
    if (it0 && !couponUsed() && C().wallet() !== '0') {
      early = { items: it0, promise: ask(it0, null, '') };
      // Kept for the next views, and the element gets the store's own price and currency even before (or without)
      // a wallet: the wallet check is redone for that currency (availablepaymentmethodschange).
      early.promise.then(function (q) {
        if (!q || q.error || !q.amount || !q.guest_ok) return;
        remember(keyOf(it0), q);
        if (!available && !done) {
          try { elements.update({ amount: q.amount, currency: q.currency }); currencyKnown = true; } catch (e) { /* stays as it is */ }
        }
      }).catch(function () { /* handled in refresh when used */ });
    }
    // Built with the last known price and currency (this tab), else a stand-in; corrected when the quote arrives.
    var seed = it0 ? recall(keyOf(it0)) : null;
    // Is the element on the store's currency? Only then does "no wallet" count for the rest of the tab.
    var currencyKnown = !!seed || !!lastCurrency();
    try {
      elements = stripe.elements({ mode: 'payment', amount: seed ? seed.amount : 100, currency: seed ? seed.currency : (lastCurrency() || 'usd'), captureMethod: cfg.capture });
    } catch (e) {
      // A saved value Stripe refuses: the plain stand-in instead.
      if (seed) forget(keyOf(it0));
      currencyKnown = false;
      elements = stripe.elements({ mode: 'payment', amount: 100, currency: 'usd', captureMethod: cfg.capture });
    }
    var t = cfg.type;
    var apple = { dark: 'black', light: 'white', 'light-outline': 'white-outline' }[cfg.theme] || 'black';
    express = elements.create('expressCheckout', {
      buttonType: { applePay: t, googlePay: t },
      buttonTheme: { applePay: apple, googlePay: cfg.theme === 'dark' ? 'black' : 'white' },
      buttonHeight: cfg.height,
      // The store's name in the wallet sheet (Stripe's account name when not set).
      business: cfg.business ? { name: cfg.business } : undefined,
    });
    express.mount(mountEl);
    function wallets(m) {
      available = !!m && Object.keys(m).some(function (k) { return m[k]; });
      if (available) C().wallet('1');
      else if (currencyKnown) C().wallet('0');
      if (available) refresh();
      else show(false);
    }
    express.on('ready', function (e) { wallets(e && e.availablePaymentMethods); });
    // The store currency replaces the stand-in one: the wallets on offer can change with it. This event names them
    // paymentMethods (ready says availablePaymentMethods).
    express.on('availablepaymentmethodschange', function (e) { if (!done) wallets(e && (e.paymentMethods || e.availablePaymentMethods)); });
    express.on('click', function (e) {
      // Resolved at once (wallets wait at most a second), from the quote already on the page, if it is still current.
      if (busy || done || !quote) return;
      // Not resolved (the wallet gives up after a second): the price is being worked out again.
      if (!same(items(), quote.items) || couponUsed()) { say(cfg.text.updating); later(); return; }
      say('');
      open = true;
      seq++;
      current = quote;
      address = null;
      var o = { emailRequired: true, phoneNumberRequired: true, shippingAddressRequired: true, shippingRates: rates(quote) };
      if (quote.countries.length) o.allowedShippingCountries = quote.countries;
      if (quote.lines.length) o.lineItems = quote.lines;
      e.resolve(o);
    });
    express.on('shippingaddresschange', function (e) {
      var a = e.address || {};
      address = { country: a.country || '', state: a.state || '', postal_code: a.postal_code || '', city: a.city || '' };
      var base = current || quote;
      if (!base) { e.reject(); return; }
      ask(base.items, address, '').then(function (q) {
        if (!q || q.error || !q.amount) { e.reject(); return; }
        current = q;
        elements.update({ amount: q.amount });
        e.resolve({ shippingRates: rates(q), lineItems: q.lines });
      }).catch(function () { e.reject(); });
    });
    express.on('shippingratechange', function (e) {
      var id = e.shippingRate && e.shippingRate.id;
      var base = current || quote;
      if (!base) { e.reject(); return; }
      ask(base.items, address, id === 'none' ? '' : id).then(function (q) {
        if (!q || q.error || !q.amount) { e.reject(); return; }
        current = q;
        elements.update({ amount: q.amount });
        e.resolve({ lineItems: q.lines });
      }).catch(function () { e.reject(); });
    });
    express.on('cancel', function () {
      busy = false;
      open = false;
      current = null;
      address = null;
      // Back to the page's own total (an address may have changed it).
      if (quote) elements.update({ amount: quote.amount });
      // A fresh price behind it (a click may have dropped the one on its way).
      later();
    });
    express.on('confirm', function (e) {
      busy = true;
      var q = current || quote;
      var bd = e.billingDetails || {};
      var sh = e.shippingAddress || {};
      var rate = e.shippingRate && e.shippingRate.id !== 'none' ? e.shippingRate.id : '';
      var sent = false;
      // retry: the shop said no order was made, or nothing was sent: the shopper can try again here. Otherwise an order
      // may exist (maybe paid): no new try here, only on that order's payment page (no second order or charge).
      function fail(msg, payUrl, retry) {
        if (e.paymentFailed) e.paymentFailed({ reason: 'fail' });
        open = false;
        if (retry || !sent) {
          busy = false;
          say(msg || cfg.text.failed);
        } else {
          done = true;
          available = false;
          mountEl.hidden = true;
          say(payUrl ? (msg || cfg.text.failed) : cfg.text.unconfirmed, payUrl);
        }
        show(false);
      }
      elements.submit().then(function (r) {
        if (r.error) throw r.error;
        return stripe.createConfirmationToken({ elements: elements });
      }).then(function (r) {
        if (r.error) throw r.error;
        sent = true;
        return post(cfg.pay_url, {
          where: page, items: q.items, shipping_method: rate, total: q.total, cart: fromCart(),
          confirmation_token: r.confirmationToken.id, attempt: attemptId(),
          customer: { email: bd.email || '', phone: bd.phone || '', name: sh.name || bd.name || '', address: sh.address || bd.address || {} },
        });
      }).then(function (answer) {
        if (!answer) return;
        if (answer.redirect) { window.location.assign(answer.redirect); return; }
        if (answer.action === 'next' && answer.client_secret) {
          return stripe.handleNextAction({ clientSecret: answer.client_secret }).then(function (res) {
            if (res.error) { fail(res.error.message, answer.pay_url); return; }
            var u = answer.return_url;
            window.location.assign(u + (u.indexOf('?') === -1 ? '?' : '&') + 'payment_intent=' + encodeURIComponent(res.paymentIntent.id));
          });
        }
        // The price changed since it was shown: the kept quote is dropped and the page asks again.
        if (answer.order === false && answer.field === 'total') { forget(keyOf(q.items)); later(); }
        fail(answer.error, answer.pay_url, answer.order === false);
      }).catch(function (err) { fail(err && err.message ? err.message : cfg.text.unreachable); });
    });

    source.addEventListener('change', later);
    source.addEventListener('input', later);
    teardown = function () {
      window.clearTimeout(timer);
      source.removeEventListener('change', later);
      source.removeEventListener('input', later);
      try { express.destroy(); } catch (x) { /* already gone */ }
      // Back to how the page came, so a copy Turbo keeps (Back button) is set up again when shown.
      if (box.getAttribute('data-rpss-fallback') === '1') {
        if (box.parentNode) box.parentNode.removeChild(box);
      } else {
        while (box.firstChild) box.removeChild(box.firstChild);
        box.removeAttribute('data-rpss-init');
        box.classList.remove('rpss-x', 'rpss-x-wait');
        box.hidden = true;
      }
      teardown = null;
      held = null;
    };
    held = { box: box, source: source };
  }
  var held = null; // the box and form the buttons are set up in
  // Tear down when the part of the page holding the buttons is about to be replaced (whole page or a frame).
  function dropIfInside(root) {
    if (!teardown || !held) return;
    if (!root || root === document || root.contains(held.box) || root.contains(held.source)) teardown();
  }

  // Stripe.js loads with defer from js.stripe.com; with Turbo this script may run first. Waits up to 10 seconds.
  function start(tries) {
    if (typeof window.Stripe === 'function') { init(); return; }
    if (tries > 0) window.setTimeout(function () { start(tries - 1); }, 200);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { start(50); });
  else start(50);
  document.addEventListener('turbo:load', function () { start(50); });
  // A frame redraw (a theme's cart updating in place) brings a new form: set up again.
  document.addEventListener('turbo:frame-load', function () { start(50); });
  document.addEventListener('turbo:before-cache', function () { dropIfInside(document); });
  document.addEventListener('turbo:before-render', function () { dropIfInside(document); });
  document.addEventListener('turbo:before-frame-render', function (e) { dropIfInside(e.target); });
})();
