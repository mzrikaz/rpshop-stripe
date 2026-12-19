# Changelog

## 0.1.3
- First public release (early): card payments are set up and working in test mode; more payment checks follow in the next releases. Homepage link points to the plugin's GitHub page.

## 0.1.2
- Fixed: settings saved in Shop › Settings › Payments › Stripe (keys, Enable) seemed lost. They were saved but read back wrongly. Saved settings now show again.
- A save now says so when the settings could not be stored, instead of reporting success.

## 0.1.1
- Can now be turned on next to RP Shop. It reads your old WooCommerce Stripe settings with the "site options" permission instead of declaring itself the replacement plugin, which RustPress refused.

## 0.1.0
- First release: card payments through Stripe for RP Shop, with Link, 3D Secure, saved cards, refunds from the order screen, authorize now and capture later, and webhooks set up from the settings screen.
- Replaces WooCommerce Stripe Gateway on stores moved from WordPress: uses its saved keys and settings, its customers and saved cards, and its order records.
- Refunds made in the Stripe dashboard are recorded on the order (needs RP Shop 0.25.0).
