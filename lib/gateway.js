// The gateway entry in RP Shop (filter rpshop_payment_gateways; RP Shop caches the list 5 minutes for all visitors,
// so it never varies per visitor) and the read-only AI tool rpshop_stripe_status.
const settings = require('./settings.js');
const api = require('./stripe-api.js');
const { ALIASES } = require('./orders.js');

const ID = 'stripe';
// Must equal this plugin's folder name: RP Shop trusts payment actions only from the gateway's own plugin.
const SLUG = 'rpshop-stripe';

function register(rp) {
  rp.addFilter('rpshop_payment_gateways', async (list) => {
    const c = await settings.load(rp);
    // Always listed (so it can be set up and late webhooks for earlier orders are trusted); offered only when on and set up.
    return [].concat(Array.isArray(list) ? list : [], {
      id: ID,
      title: c.title,
      description: c.description,
      plugin: SLUG,
      enabled: c.enabled && c.ready,
      // tokens only with saved payment methods on (RP Shop then offers My account › Payment methods and "Add").
      supports: ['refunds', 'capture'].concat(c.saved_cards ? ['tokens'] : []),
      // Older ids of WooCommerce Stripe Gateway (stripe_ideal...): orders paid under them stay refundable here.
      aliases: ALIASES,
    });
  });

  rp.registerAiTool('rpshop_stripe_status', {
    description: 'Stripe set-up check for RP Shop: on or off, test or live mode, which keys and webhook secrets are stored (never their values), where they come from, capture and saved-card settings, the webhook address and when the last verified webhook arrived.',
    risk: 'read',
    ability: 'site',
    inputSchema: { type: 'object', properties: {} },
  }, async () => {
    const c = await settings.load(rp);
    let last = null;
    try { last = await rp.cache.get('webhook-last', 'rpshop-stripe'); } catch (e) { last = null; }
    let account = null;
    if (c.ready) {
      const r = await api.request(rp, 'GET', 'balance', {});
      account = r.ok ? { reachable: true, livemode: !!r.data.livemode } : { reachable: false, error: r.error.code || r.error.type };
    }
    return {
      enabled: c.enabled,
      offered_at_checkout: c.enabled && c.ready,
      mode: c.mode,
      keys_set: { test: !!(c.publishables.test && c.secrets.test), live: !!(c.publishables.live && c.secrets.live) },
      keys_from: c.keys_from,
      webhook_secret_set: { test: !!c.webhook_secrets.test, live: !!c.webhook_secrets.live },
      webhook_url: require('./settings-screen.js').webhookUrl(rp),
      last_webhook: last && typeof last === 'object' && Number.isFinite(Number(last.at)) ? { at: new Date(Number(last.at) * 1000).toISOString(), type: String(last.type || ''), mode: String(last.mode || '') } : null,
      capture_at_once: c.capture,
      saved_cards: c.saved_cards,
      express_buttons: c.express.on,
      payment_methods_from: 'Stripe dashboard (Settings › Payment methods)',
      stripe_account: account,
    };
  });
}

module.exports = { register, ID, SLUG };
