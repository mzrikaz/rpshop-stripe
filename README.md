# RP Shop Stripe Gateway: a RustPress plugin for Stripe card payments

[![Downloads](https://img.shields.io/github/downloads/mzrikaz/rpshop-stripe/total)](https://github.com/mzrikaz/rpshop-stripe/releases)
[![Release](https://img.shields.io/github/v/release/mzrikaz/rpshop-stripe)](https://github.com/mzrikaz/rpshop-stripe/releases/latest)

Take card payments with Stripe in an RP Shop store on [RustPress](https://rustpress.witsberry.com). It also replaces WooCommerce Stripe Gateway when you move a WooCommerce store to RustPress: your keys, settings, customers and saved cards carry over.

> Early release: try it in Stripe test mode before taking real payments.

## What it does
- Card payments with Stripe's secure card form, including 3D Secure and Link.
- Card details go straight from the customer's browser to Stripe. Your site never sees or stores them.
- Charge at once, or authorize now and capture later from the order screen (in full or in part).
- Refunds from the order screen, in full or in part. Refunds you make in the Stripe dashboard are added to the order too.
- Saved cards for signed-in customers, kept by Stripe. Customers manage them in My account.
- Webhooks set up for you from the settings screen.
- Test mode with your Stripe test keys.

## Requirements
- RustPress 0.1.36 or later.
- RP Shop 0.25.0 or later.
- A Stripe account.

## Installation
1. In RustPress, go to Plugins › Add New and install RP Shop Stripe Gateway (RP Shop must be installed).
2. Activate it.
3. Go to Shop › Settings › Payments › Stripe.

## Settings
- **Keys:** paste your publishable and secret keys from the Stripe dashboard (Developers › API keys). Secret keys are checked with Stripe before they are saved and are never shown again.
- **Set up the webhook now:** tick it and save. The plugin creates the webhook in your Stripe account for the mode in use and stores its signing secret.
- **Test mode:** uses your test keys. Turn it off to take real payments.
- **Capture payments at once:** turn off to authorize only. Authorizations expire after 7 days.
- **Saved cards**, **Link**, **Card form layout**, **Order number on card statements**, **Debug log**.

## Moving from WooCommerce Stripe Gateway
- Your saved Stripe settings (keys, test mode, capture, saved cards) are read as they are. Anything you save here takes over.
- Orders keep their Stripe records, so old orders can still be refunded. Old held orders are captured when you move them to Processing or Completed, and released when you cancel them.
- Customers keep their saved cards.
- Tick "Set up the webhook now" once: the old webhook address (`/?wc-api=wc_stripe`) is replaced by the new one.

Not included (they need WooCommerce itself): the block checkout, WooCommerce Subscriptions and Pre-Orders, Terminal (in-person payments in the WooCommerce app), "Connect with Stripe" sign-in (use API keys instead), WooCommerce inbox notes and usage tracking, and the Agentic Commerce product feed. Apple Pay, Google Pay, Amazon Pay and local payment methods come in a later release.

## Privacy and outside services
- The plugin talks to Stripe (api.stripe.com) from your server, and loads Stripe.js from js.stripe.com on the payment page of orders paid with Stripe. Stripe's privacy policy applies: https://stripe.com/privacy
- Sent to Stripe for each payment: amount, currency, order number, the customer's name, email and phone, and your site address. For signed-in customers, a Stripe customer record is also made with their name, email, phone, username and account number.

## What it stores
- Settings in one option, `rpshop_stripe_settings`.
- On orders: the Stripe payment, charge and customer IDs, whether it was captured, card brand, Stripe fee and net amount, refund ID.
- On customer accounts: their Stripe customer ID.
- When Stripe doesn't answer a payment request: a short retry record on the order (Stripe payment method and customer IDs, the request key and the return address), removed once the payment is settled.
- No card numbers or card data.

## FAQ
**Do I need a webhook?** Yes. Payments complete without it, but refunds and captures made in the Stripe dashboard, and slow payments, are only seen through it.

**Which currencies?** Any currency your Stripe account accepts.

## Licence
GPL-3.0-or-later. Stripe, Link and the Stripe logo (the plugin icon) are trademarks of Stripe, Inc. and are not covered by this licence.
