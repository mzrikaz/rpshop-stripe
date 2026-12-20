// Loads Stripe.js and assets/express.js on product pages, the cart page and the checkout page, each only when turned
// on in the Stripe settings (express.where). The data given to the script is the same for every visitor (no nonce, no
// visitor data), so these pages stay page-cacheable.
const settings = require('./settings.js');
const { QUOTE_PATH, PAY_PATH } = require('./express-route.js');

const STRIPE_JS = 'https://js.stripe.com/v3/';
// In the head (Turbo keeps head scripts across visits; the browser finds it early), with a fixed version so the
// address stays the same across plugin updates and browsers keep their copy. Shared with form.js.
const STRIPE_JS_OPTS = { strategy: 'defer', footer: false, version: 'v3' };
const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');

// Which shop page this is: RP Shop knows its cart and checkout pages' addresses (filter rpshop_page_kind, 0.28.0).
// Product pages are known by their address; other paths ask only when the cart or checkout buttons are on.
async function pageOf(rp, path, where) {
  if (/^\/product\/[^/]+\/?$/.test(path)) return 'product';
  if (!where.cart && !where.checkout) return '';
  // Only page-like paths ask (not files, feeds or admin).
  if (!/^\/[A-Za-z0-9_%\/-]{0,200}$/.test(path) || /^\/(?:wp-|rp-|feed\/)/.test(path)) return '';
  try {
    const k = await rp.applyFilters('rpshop_page_kind', '', path);
    return k === 'cart' || k === 'checkout' ? k : '';
  } catch (e) { return ''; }
}

// Stripe.js takes a language, plus a region only for these few; others get the language alone.
function stripeLocale(raw) {
  const l = String(raw || '').replace('_', '-');
  if (['en-GB', 'fr-CA', 'pt-BR', 'zh-HK', 'zh-TW'].includes(l.slice(0, 5))) return l.slice(0, 5);
  if (/^es-(MX|AR|CO|CL|PE|VE|UY|EC|GT|CR|DO|PR|BO|PY|SV|HN|NI|PA)$/.test(l.slice(0, 5))) return 'es-419';
  const m = /^([a-z]{2,3})(?:-|$)/.exec(l);
  return m ? m[1] : 'auto';
}

// The page kind when express buttons show here, else ''. settings.load is memoised per request.
async function here(rp) {
  const c = await settings.load(rp);
  if (!c.enabled || !c.ready || !c.express.on) return '';
  const page = await pageOf(rp, String((rp.request() || {}).path || ''), c.express.where);
  if (!page || !c.express.where[page]) return '';
  // An empty cart page has no buttons to show: no Stripe.js download (RP Shop 0.31.0 filter rpshop_cart_count).
  if (page === 'cart') {
    let n = 1;
    // Only a real number 0 hides the buttons; anything else (no answer, an error) keeps them.
    try { const v = await rp.applyFilters('rpshop_cart_count', 0); n = typeof v === 'number' && Number.isFinite(v) ? v : 1; } catch (e) { n = 1; }
    if (n === 0) return '';
  }
  return page;
}

function register(rp) {
  rp.addAction('rp_enqueue_scripts', async () => {
    const page = await here(rp);
    if (!page) return;
    const c = await settings.load(rp);
    rp.enqueueScript('rpshop-stripe-js', STRIPE_JS, STRIPE_JS_OPTS);
    rp.enqueueScript('rpshop-stripe-express-cache', 'assets/express-cache.js', { strategy: 'defer', footer: false });
    rp.enqueueScript('rpshop-stripe-express', 'assets/express.js', { deps: ['rpshop-stripe-js', 'rpshop-stripe-express-cache'], strategy: 'defer', footer: false });
    rp.enqueueStyle('rpshop-stripe-express', 'assets/express.css');
    const __ = (t) => (typeof rp.__ === 'function' ? rp.__(t, 'rpshop-stripe') : t);
    rp.localizeScript('rpshop-stripe-express', 'rpssExpress', {
      // No page kind here: the script finds the page from what it shows, so this inline data is the same on product,
      // cart and checkout pages (Turbo doesn't add a new copy on each visit). These say where buttons are on.
      where: c.express.where,
      pk: c.publishable,
      capture: c.capture ? 'automatic' : 'manual',
      type: c.express.type,
      theme: c.express.theme,
      // 44 px at least: touch target size (Stripe allows 40).
      height: Math.max(44, c.express.height),
      // The business name in the wallet sheet ('' : the Stripe account's).
      business: c.descriptor || '',
      locale: stripeLocale(((rp.context() || {}).site || {}).language),
      quote_url: home(rp) + QUOTE_PATH.slice(1),
      pay_url: home(rp) + PAY_PATH.slice(1),
      text: {
        or: __('or fill in your details below'),
        // %s: the link to the terms page, its text terms_link.
        terms: __('By paying, you accept our %s.'),
        terms_link: __('terms'),
        pay_page: __('Finish paying for your order'),
        updating: __('Updating the price. Please try again.'),
        unconfirmed: __('We could not confirm your payment. Please check your email or your account before trying again.'),
        shipping_later: __('Shipping: added for your address'),
        no_shipping: __('No shipping charge'),
        failed: __('The payment could not be completed. Please try again or use the checkout.'),
        unreachable: __('We could not reach the shop. Please check your email before trying again.'),
        unexpected: __('Unexpected answer. Please check your email before trying again.'),
      },
    });
  });
}

module.exports = { register, pageOf, STRIPE_JS, STRIPE_JS_OPTS };
