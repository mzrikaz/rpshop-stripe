// Order-pay page: Stripe's Payment Element (cards and the local methods the Stripe dashboard turns on) and, when on,
// the Express Checkout Element (Apple Pay, Google Pay, Link, Amazon Pay...) in the form lib/form.js prints
// (data-rpss holds the settings). Payment details go from this browser to Stripe; this site gets only a confirmation
// token (ctoken_...) or a saved card's ID.
// Flow: elements.submit() -> stripe.createConfirmationToken() -> POST /rpshop-stripe/pay -> next action if asked
// (3D Secure, a bank page, a voucher, a QR code: stripe.handleNextAction) -> the return address, which checks the
// payment on the server.
// Stripe.js loads in the head with defer; on a Turbo visit it can arrive after this script: waits up to 10 seconds.
// Set up on load and on every turbo:load (Back button, Turbo visits; this script sits in the head and runs once).
(function () {
'use strict';
if (window.rpssPayLoaded) return;
window.rpssPayLoaded = true;
function boot(tries) {
  var form = document.querySelector('form.rpss-form[data-rpss]');
  if (!form || form.getAttribute('data-rpss-init') === '1') return;
  // A Turbo preview of a cached page is replaced at once: nothing is set up in it.
  if (document.documentElement.hasAttribute('data-turbo-preview')) return;
  if (typeof window.Stripe !== 'function' && tries > 0) {
    window.setTimeout(function () { boot(tries - 1); }, 200);
    return;
  }
  // data-rpss-init is set just before Stripe is set up (below); a failed Stripe.js load or set-up leaves it unset, so
  // a later visit tries again.
  var cfg;
  try { cfg = JSON.parse(form.getAttribute('data-rpss') || '{}'); } catch (e) { return; }
  var status = form.querySelector('.rpss-status');
  var button = form.querySelector('.rpss-submit');
  var holder = form.querySelector('.rpss-element');
  var mount = form.querySelector('.rpss-mount');
  var loading = form.querySelector('.rpss-loading');
  var newBox = form.querySelector('.rpss-new');
  var saveBox = form.querySelector('input[name="rpss_save"]');
  var expressBox = form.querySelector('.rpss-express');
  var busy = false;
  var ready = false;

  function say(text) {
    status.textContent = text || '';
    status.hidden = !text;
    if (text) { status.setAttribute('tabindex', '-1'); status.focus(); }
  }
  function lock(on) {
    busy = on;
    button.disabled = on || !canPay();
    button.setAttribute('aria-busy', on ? 'true' : 'false');
    // No switching cards or the save choice while a payment is on its way.
    Array.prototype.forEach.call(form.querySelectorAll('input[name="rpss_card"], input[name="rpss_save"]'), function (i) { i.disabled = on; });
  }
  function chosen() {
    var r = form.querySelector('input[name="rpss_card"]:checked');
    return r ? r.value : 'new';
  }
  function canPay() { return chosen() !== 'new' || ready; }

  if (typeof window.Stripe !== 'function') {
    if (loading) loading.hidden = true;
    say('The secure payment form could not load. Please check your connection and reload the page.');
    return;
  }
  // Stripe.js takes a language, plus a region only for these few; others get the language alone.
  function stripeLocale(raw) {
    var l = String(raw || '').replace('_', '-');
    if (['en-GB', 'fr-CA', 'pt-BR', 'zh-HK', 'zh-TW'].indexOf(l.slice(0, 5)) !== -1) return l.slice(0, 5);
    if (/^es-(MX|AR|CO|CL|PE|VE|UY|EC|GT|CR|DO|PR|BO|PY|SV|HN|NI|PA)$/.test(l.slice(0, 5))) return 'es-419';
    var m = /^([a-z]{2,3})(?:-|$)/.exec(l);
    return m ? m[1] : 'auto';
  }
  form.setAttribute('data-rpss-init', '1');
  // A load that failed earlier on this page: its message goes.
  say('');
  if (loading) loading.hidden = false;
  // Stripe refusing the set-up (a bad key or currency): said, and the next visit tries again.
  try {
  var stripe = window.Stripe(cfg.pk, { locale: stripeLocale(cfg.locale) });

  // Look follows the theme: colours read from the page.
  var css = window.getComputedStyle(form);
  var btn = window.getComputedStyle(button);
  // A transparent button background is no colour to give Stripe.
  var primary = /^rgba\(.*,\s*0\)$|^transparent$/.test(btn.backgroundColor) ? undefined : btn.backgroundColor;
  // Deferred intent: the methods shown are the Stripe dashboard's that fit this amount, currency and capture choice.
  var elements = stripe.elements({
    mode: 'payment',
    amount: cfg.amount,
    currency: cfg.currency,
    captureMethod: cfg.capture,
    appearance: { theme: 'stripe', variables: { colorPrimary: primary, colorText: css.color || undefined, borderRadius: btn.borderRadius || undefined } },
  });
  var element = elements.create('payment', {
    layout: cfg.layout === 'tabs' ? 'tabs' : { type: 'accordion', defaultCollapsed: false, radios: true, spacedAccordionItems: false },
    defaultValues: { billingDetails: { name: cfg.billing.name, email: cfg.billing.email, phone: cfg.billing.phone, address: cfg.address } },
    // With express buttons on, wallets sit there, not twice.
    wallets: cfg.express ? { applePay: 'never', googlePay: 'never' } : undefined,
  });
  element.mount(mount || holder);
  } catch (err) {
    try { if (element) element.destroy(); } catch (x) { /* never made */ }
    form.removeAttribute('data-rpss-init');
    if (loading) loading.hidden = true;
    say('The secure payment form could not load. Please reload the page.');
    return;
  }
  element.on('ready', function () { ready = true; if (loading) loading.hidden = true; lock(busy); });
  element.on('loaderror', function () { if (loading) loading.hidden = true; say('The secure payment form could not load. Please reload the page.'); });

  // Saved cards: the payment form shows only for "Use a new card".
  Array.prototype.forEach.call(form.querySelectorAll('input[name="rpss_card"]'), function (r) {
    r.addEventListener('change', function () {
      newBox.hidden = chosen() !== 'new';
      say('');
      lock(busy);
    });
  });
  if (saveBox) {
    saveBox.addEventListener('change', function () {
      elements.update({ setupFutureUsage: saveBox.checked ? 'off_session' : null });
    });
  }

  function post(body) {
    return window.fetch(cfg.pay_url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return { error: 'Unexpected answer (' + r.status + '). Please check your email before trying again.' }; });
    });
  }
  function go(url) { window.location.assign(url); }
  // One id per click: a retried request of the same click reuses Stripe's answer; a new click is a new try.
  function attemptId() {
    var b = new Uint8Array(16);
    window.crypto.getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }
  function base() { return { order_id: cfg.order_id, key: cfg.key, nonce: cfg.nonce, return_to: cfg.return_to, attempt: attemptId() }; }
  function withIntent(url, id) { return url + (url.indexOf('?') === -1 ? '?' : '&') + 'payment_intent=' + encodeURIComponent(id); }

  // The server's answer. Resolves true when the payment went on (redirect), false when the shopper stays.
  function handle(answer) {
    if (answer && answer.redirect) { go(answer.redirect); return Promise.resolve(true); }
    if (answer && answer.action === 'next' && answer.client_secret) {
      // 3D Secure, a bank's page, a voucher or a QR code; then the return address checks the result on the server.
      return stripe.handleNextAction({ clientSecret: answer.client_secret }).then(function (res) {
        if (res.error) { say(res.error.message || 'The payment was not confirmed.'); lock(false); return false; }
        go(withIntent(answer.return_url, res.paymentIntent.id));
        return true;
      });
    }
    say((answer && answer.error) || 'The payment could not be completed. Please try again.');
    lock(false);
    return Promise.resolve(false);
  }
  function unreachable() { say('We could not reach the shop. Please check your email before trying again.'); lock(false); return false; }

  // A confirmation token from the elements group (Payment Element or a wallet), then the server.
  function payWithToken(params, save) {
    return elements.submit().then(function (r) {
      if (r.error) { say(r.error.message); lock(false); return null; }
      return stripe.createConfirmationToken(params ? { elements: elements, params: params } : { elements: elements });
    }).then(function (r) {
      if (!r) return false;
      if (r.error) { say(r.error.message); lock(false); return false; }
      var b = base();
      b.confirmation_token = r.confirmationToken.id;
      b.save = !!save;
      return post(b).then(handle);
    });
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;
    say('');
    lock(true);
    var pick = chosen();
    if (pick !== 'new') {
      var b = base();
      b.saved = pick;
      post(b).then(handle).catch(function () { say('The payment was not confirmed. Please check your email before trying again.'); lock(false); });
      return;
    }
    payWithToken({ payment_method_data: { billing_details: { name: cfg.billing.name, email: cfg.billing.email, phone: cfg.billing.phone } } }, saveBox && saveBox.checked)
      .catch(unreachable);
  });

  // Express buttons: shown only when this browser offers at least one wallet.
  // A failure here leaves the card form working, without wallet buttons.
  if (cfg.express && expressBox) try {
    var t = cfg.express.type;
    var apple = { dark: 'black', light: 'white', 'light-outline': 'white-outline' }[cfg.express.theme] || 'black';
    var express = elements.create('expressCheckout', {
      buttonType: { applePay: t, googlePay: t },
      buttonTheme: { applePay: apple, googlePay: cfg.express.theme === 'dark' ? 'black' : 'white' },
      buttonHeight: cfg.express.height,
      // The store's name in the wallet sheet (Stripe's account name when not set).
      business: cfg.express.business ? { name: cfg.express.business } : undefined,
    });
    express.mount(expressBox.querySelector('.rpss-express-mount'));
    express.on('ready', function (e) {
      var any = e && e.availablePaymentMethods && Object.keys(e.availablePaymentMethods).some(function (k) { return e.availablePaymentMethods[k]; });
      expressBox.hidden = !any;
    });
    express.on('click', function (e) {
      if (busy) return;
      e.resolve();
    });
    express.on('cancel', function () { lock(false); });
    express.on('confirm', function (e) {
      say('');
      lock(true);
      // The wallet supplies its own billing details. The save choice goes along: the token and the server must agree.
      payWithToken(null, !!(saveBox && saveBox.checked)).then(function (ok) {
        if (!ok && e.paymentFailed) e.paymentFailed({ reason: 'fail' });
      }).catch(function () {
        if (e.paymentFailed) e.paymentFailed({ reason: 'fail' });
        unreachable();
      });
    });
  } catch (err) {
    try { if (express) express.destroy(); } catch (x) { /* never mounted */ }
    express = null;
    expressBox.hidden = true;
  }
  // Before Turbo keeps a copy of this page (Back button): Stripe's parts go and the form is as it came, so the copy
  // is set up again when shown. Once per setup.
  // Also before the next page is drawn: themes that never cache shop pages (Brisk) don't send before-cache.
  document.addEventListener('turbo:before-cache', cleanup);
  document.addEventListener('turbo:before-render', cleanup);
  function cleanup() {
    document.removeEventListener('turbo:before-cache', cleanup);
    document.removeEventListener('turbo:before-render', cleanup);
    try { element.destroy(); } catch (x) { /* already gone */ }
    try { if (express) express.destroy(); } catch (x) { /* already gone */ }
    form.removeAttribute('data-rpss-init');
    if (loading) loading.hidden = false;
    if (expressBox) expressBox.hidden = true;
    say('');
  }
  lock(false);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { boot(50); });
else boot(50);
document.addEventListener('turbo:load', function () { boot(50); });
})();
