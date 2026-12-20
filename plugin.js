// RP Shop Stripe Gateway: wiring only. The work is in lib/ (map in AGENTS.md).
const rp = require('rustpress')();

require('./lib/gateway.js').register(rp);
require('./lib/settings-screen.js').register(rp);
require('./lib/form.js').register(rp);
require('./lib/pay-route.js').register(rp);
// Express buttons on product, cart and checkout pages (0.4.0).
require('./lib/express-route.js').register(rp);
require('./lib/express-assets.js').register(rp);
require('./lib/webhook.js').register(rp);
// "Re-check payment with Stripe" on RP Shop's order screen (0.5.0).
// My account: add a payment method (0.6.0).
require('./lib/add-method.js').register(rp);
// No second charge for the same purchase moments later (0.6.0).
require('./lib/duplicate.js').register(rp);
require('./lib/order-actions.js').register(rp);
require('./lib/refund.js').register(rp);
require('./lib/capture.js').register(rp);
require('./lib/saved-cards.js').register(rp);
require('./lib/reconcile.js').register(rp);
require('./lib/privacy.js').register(rp);
require('./lib/ai-tools.js').register(rp);

rp.run();
