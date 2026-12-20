// My account › Payment methods › Add a payment method (lib/add-method.js prints the form; data-rpss-add holds its
// settings). Stripe's Payment Element in setup mode -> a confirmation token -> POST /rpshop-stripe/setup -> 3D Secure
// or a bank page if asked (stripe.handleNextAction) -> back to the list. Payment details go to Stripe only.
// Runs on load and on every turbo:load (themes with instant page changes); a form is set up once.
(function () {
  'use strict';
  if (window.rpssAddLoaded) return;
  window.rpssAddLoaded = true;

  function boot(tries) {
    var form = document.querySelector('form.rpss-add[data-rpss-add]');
    if (!form || form.getAttribute('data-rpss-init') === '1') return;
    if (document.documentElement.hasAttribute('data-turbo-preview')) return;
    if (typeof window.Stripe !== 'function') {
      if (tries > 0) { window.setTimeout(function () { boot(tries - 1); }, 200); return; }
    }
    var cfg;
    try { cfg = JSON.parse(form.getAttribute('data-rpss-add') || '{}'); } catch (e) { return; }
    var status = form.querySelector('.rpss-status');
    var button = form.querySelector('.rpss-submit');
    var mount = form.querySelector('.rpss-mount');
    var loading = form.querySelector('.rpss-loading');
    var ready = false;
    var busy = false;
    // role=alert announces it; no focus move (it would be read twice).
    function say(t) {
      status.textContent = t || '';
      status.hidden = !t;
    }
    function lock(on) {
      busy = on;
      button.disabled = on || !ready;
      button.setAttribute('aria-busy', on ? 'true' : 'false');
    }
    if (typeof window.Stripe !== 'function') {
      if (loading) loading.hidden = true;
      say('The secure form could not load. Please check your connection and reload the page.');
      return;
    }
    form.setAttribute('data-rpss-init', '1');
    var stripe, elements, element;
    try {
      stripe = window.Stripe(cfg.pk, { locale: cfg.locale || 'auto' });
      var css = window.getComputedStyle(form);
      var btn = window.getComputedStyle(button);
      var primary = /^rgba\(.*,\s*0\)$|^transparent$/.test(btn.backgroundColor) ? undefined : btn.backgroundColor;
      // Setup mode: only methods that can be saved for later, from the Stripe dashboard's list.
      elements = stripe.elements({ mode: 'setup', currency: cfg.currency, setupFutureUsage: 'off_session', appearance: { theme: 'stripe', variables: { colorPrimary: primary, colorText: css.color || undefined, borderRadius: btn.borderRadius || undefined } } });
      element = elements.create('payment', { layout: cfg.layout === 'tabs' ? 'tabs' : { type: 'accordion', defaultCollapsed: false, radios: true, spacedAccordionItems: false }, wallets: { applePay: 'never', googlePay: 'never' } });
      element.mount(mount);
    } catch (err) {
      form.removeAttribute('data-rpss-init');
      if (loading) loading.hidden = true;
      say('The secure form could not load. Please reload the page.');
      return;
    }
    element.on('ready', function () { ready = true; if (loading) loading.hidden = true; lock(busy); });
    element.on('loaderror', function () { if (loading) loading.hidden = true; say('The secure form could not load. Please reload the page.'); });

    function post(body) {
      return window.fetch(cfg.setup_url, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      }).then(function (r) { return r.json().catch(function () { return { error: 'Unexpected answer (' + r.status + '). Please reload the page.' }; }); });
    }

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (busy || !ready) return;
      say('');
      lock(true);
      elements.submit().then(function (r) {
        if (r.error) throw r.error;
        return stripe.createConfirmationToken({ elements: elements });
      }).then(function (r) {
        if (r.error) throw r.error;
        return post({ nonce: cfg.nonce, confirmation_token: r.confirmationToken.id });
      }).then(function (a) {
        if (a && a.redirect) { window.location.assign(a.redirect); return; }
        if (a && a.action === 'next' && a.client_secret) {
          return stripe.handleNextAction({ clientSecret: a.client_secret }).then(function (res) {
            if (res.error) { say(res.error.message || 'The payment method was not confirmed.'); lock(false); return; }
            var si = res.setupIntent || {};
            // Not confirmed by the bank or card (3D Secure failed): the customer stays here to try again.
            if (si.status === 'requires_payment_method' || si.status === 'canceled') {
              say((si.last_setup_error && si.last_setup_error.message) || 'The payment method was not confirmed. Please try again or use another one.');
              lock(false);
              return;
            }
            window.location.assign(cfg.return_url + (cfg.return_url.indexOf('?') === -1 ? '?' : '&') + 'rps_added=1');
          });
        }
        say((a && a.error) || 'The payment method could not be added. Please try again.');
        lock(false);
      }).catch(function (err) {
        say(err && err.message ? err.message : 'We could not reach the shop. Please check your connection and try again.');
        lock(false);
      });
    });

    // Before Turbo keeps a copy of the page or draws the next one: Stripe's part goes, the form is as it came.
    function cleanup() {
      document.removeEventListener('turbo:before-cache', cleanup);
      document.removeEventListener('turbo:before-render', cleanup);
      try { element.destroy(); } catch (x) { /* already gone */ }
      form.removeAttribute('data-rpss-init');
      if (loading) loading.hidden = false;
      say('');
    }
    document.addEventListener('turbo:before-cache', cleanup);
    document.addEventListener('turbo:before-render', cleanup);
    lock(false);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { boot(50); });
  else boot(50);
  document.addEventListener('turbo:load', function () { boot(50); });
})();
