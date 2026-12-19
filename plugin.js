// RP Shop Stripe Gateway: wiring only. The work is in lib/ (map in AGENTS.md).
const rp = require('rustpress')();

require('./lib/gateway.js').register(rp);
require('./lib/settings-screen.js').register(rp);
require('./lib/form.js').register(rp);
require('./lib/pay-route.js').register(rp);
require('./lib/webhook.js').register(rp);
require('./lib/refund.js').register(rp);
require('./lib/capture.js').register(rp);
require('./lib/saved-cards.js').register(rp);

rp.run();
