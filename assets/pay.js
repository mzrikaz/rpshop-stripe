// Order-pay page: Stripe's Payment Element in the form lib/form.js prints (data-rpss holds the settings).
// Card details go from this browser to Stripe; this site only gets a payment method ID (pm_...).
// Flow: elements.submit() -> stripe.createPaymentMethod() -> POST /rpshop-stripe/pay -> 3D Secure if asked
// (stripe.handleNextAction) -> the return address, which checks the payment on the server.
(function () {
  'use strict';
  var form = document.querySelector('form.rpss-form[data-rpss]');
  if (!form) return;
  var cfg;
  try { cfg = JSON.parse(form.getAttribute('data-rpss') || '{}'); } catch (e) { return; }
  var status = form.querySelector('.rpss-status');
  var button = form.querySelector('.rpss-submit');
  var holder = form.querySelector('.rpss-element');
  var mount = form.querySelector('.rpss-mount');
  var loading = form.querySelector('.rpss-loading');
  var newBox = form.querySelector('.rpss-new');
  var saveBox = form.querySelector('input[name="rpss_save"]');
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
    say('The secure card form could not load. Please check your connection and reload the page.');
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
  var stripe = window.Stripe(cfg.pk, { locale: stripeLocale(cfg.locale) });

  // Look follows the theme: colours and font read from the page.
  var css = window.getComputedStyle(form);
  var btn = window.getComputedStyle(button);
  // A transparent button background is no colour to give Stripe.
  var primary = /^rgba\(.*,\s*0\)$|^transparent$/.test(btn.backgroundColor) ? undefined : btn.backgroundColor;
  var opts = {
    mode: 'payment',
    amount: cfg.amount,
    currency: cfg.currency,
    captureMethod: cfg.capture,
    paymentMethodCreation: 'manual',
    paymentMethodTypes: cfg.types,
    appearance: { theme: 'stripe', variables: { colorPrimary: primary, colorText: css.color || undefined, borderRadius: btn.borderRadius || undefined } },
  };
  var elements = stripe.elements(opts);
  var element = elements.create('payment', {
    layout: cfg.layout === 'tabs' ? 'tabs' : { type: 'accordion', defaultCollapsed: false, radios: false, spacedAccordionItems: false },
    defaultValues: { billingDetails: { name: cfg.billing.name, email: cfg.billing.email, phone: cfg.billing.phone, address: cfg.address } },
  });
  element.mount(mount || holder);
  element.on('ready', function () { ready = true; if (loading) loading.hidden = true; lock(busy); });
  element.on('loaderror', function () { if (loading) loading.hidden = true; say('The secure card form could not load. Please reload the page.'); });

  // Saved cards: the new-card form shows only for "Use a new card".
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
  function withIntent(url, id) { return url + (url.indexOf('?') === -1 ? '?' : '&') + 'payment_intent=' + encodeURIComponent(id); }

  function handle(answer) {
    if (answer && answer.redirect) return go(answer.redirect);
    if (answer && answer.action === 'next' && answer.client_secret) {
      return stripe.handleNextAction({ clientSecret: answer.client_secret }).then(function (res) {
        if (res.error) { say(res.error.message || 'The payment was not confirmed.'); lock(false); return; }
        // The return address checks the result on the server and opens the thank-you page.
        go(withIntent(answer.return_url, res.paymentIntent.id));
      });
    }
    say((answer && answer.error) || 'The payment could not be completed. Please try again.');
    lock(false);
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;
    say('');
    lock(true);
    var base = { order_id: cfg.order_id, key: cfg.key, nonce: cfg.nonce, return_to: cfg.return_to, attempt: attemptId() };
    var pick = chosen();
    if (pick !== 'new') {
      base.saved = pick;
      post(base).then(handle).catch(function () { say('The payment was not confirmed. Please check your email before trying again.'); lock(false); });
      return;
    }
    elements.submit().then(function (r) {
      if (r.error) { say(r.error.message); lock(false); return null; }
      return stripe.createPaymentMethod({ elements: elements, params: { billing_details: { name: cfg.billing.name, email: cfg.billing.email, phone: cfg.billing.phone } } });
    }).then(function (r) {
      if (!r) return;
      if (r.error) { say(r.error.message); lock(false); return; }
      base.payment_method = r.paymentMethod.id;
      base.save = !!(saveBox && saveBox.checked);
      return post(base).then(handle);
    }).catch(function () {
      say('We could not reach the shop. Please check your email before trying again.');
      lock(false);
    });
  });
  lock(false);
})();
