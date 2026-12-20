# RP Shop Stripe Gateway: a RustPress plugin for Stripe payments

[![Downloads](https://img.shields.io/github/downloads/mzrikaz/rpshop-stripe/total)](https://github.com/mzrikaz/rpshop-stripe/releases)
[![Release](https://img.shields.io/github/v/release/mzrikaz/rpshop-stripe)](https://github.com/mzrikaz/rpshop-stripe/releases/latest)

Take payments with Stripe (cards, Apple Pay, Google Pay, Link and local payment methods) in an RP Shop store on [RustPress](https://rustpress.witsberry.com). It also replaces WooCommerce Stripe Gateway when you move a WooCommerce store to RustPress: your keys, settings, customers and saved cards carry over.

> Early release: try it in Stripe test mode before taking real payments.

![RP Shop Stripe Gateway: express wallet buttons, the card form and local payment methods on RP Shop's payment page](screenshot.webp)

## What it does
- Card payments with Stripe's secure payment form, including 3D Secure.
- Local payment methods in the same form: iDEAL, Bancontact, EPS, Przelewy24, BLIK, Klarna, Afterpay / Clearpay, Affirm, Alipay, WeChat Pay, Cash App Pay, SEPA Direct Debit, ACH, Boleto, OXXO, Multibanco and more. You turn them on in your Stripe dashboard (Settings › Payment methods); each customer sees the ones that fit their order.
- Express checkout buttons on the payment page, and on product, cart and checkout pages if you choose: Apple Pay, Google Pay, Link, Amazon Pay and other wallets your Stripe dashboard turns on. The wallet gives the address; shipping and tax are added for it.
- Vouchers and bank transfers wait On hold with a link to the voucher until Stripe confirms the payment.
- Payment details go straight from the customer's browser to Stripe. Your site never sees or stores them.
- Charge at once, or authorize now and capture later from the order screen (in full or in part).
- Refunds from the order screen, in full or in part. Refunds you make in the Stripe dashboard are added to the order too.
- Saved payment methods for signed-in customers, kept by Stripe: cards, bank debits (SEPA and others) and Link. Customers add and remove them in My account › Payment methods.
- No second charge when a customer places the same order again moments after paying.
- Level 3 card data for US stores (lower fees on business cards, when your Stripe account has it).
- Missed webhooks are fetched from Stripe every hour and handled.
- Webhooks set up for you from the settings screen, plus an hourly check with Stripe so a missed webhook can't leave a paid order unpaid.
- Disputes put the order On hold and tell you; the outcome moves it on.
- Fraud reviews (Stripe Radar) put the order On hold until you approve the payment in Stripe.
- "Re-check payment with Stripe" on the order screen, for orders whose webhook was missed.
- Store health in the settings: how the webhooks are doing and whether Stripe needs account details, with a daily notice when something needs you.
- Emails you and the customer if a refund fails at Stripe.
- Personal data export and erase (Tools › Export / Erase Personal Data) include the Stripe records.
- Read-only AI tools for your site's agents: balance, charges, payments, disputes, payouts.
- Test mode with your Stripe test keys.

## Requirements
- RustPress 0.1.39 or later.
- RP Shop 0.31.0 or later.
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
- **Express checkout buttons:** on or off, with button text, colour and height, and whether they also show on product pages, the cart page and the checkout page. They pay the full price (coupons go through the normal checkout) and show a line linking to your terms page. Saving with them on registers your domain for Apple Pay (a public https address is needed).
- Themes that replace RP Shop's product, cart or checkout templates can choose where the buttons go with `<div class="rps-express" data-rps-express="product" hidden></div>` (or `cart`, `checkout`); without it they go under the buy button, in the cart totals or above the checkout form.
- **Business name in wallets:** the name in Apple Pay and Google Pay sheets (empty: your Stripe account's).
- **Saved cards**, **Payment form layout**, **Order number on card statements**, **Debug log**.
- Which payment methods show is set in your Stripe dashboard, not here.

## Moving from WooCommerce Stripe Gateway
- Your saved Stripe settings (keys, test mode, capture, saved cards) are read as they are. Anything you save here takes over.
- Orders keep their Stripe records, so old orders can still be refunded, including ones paid with the older per-method choices (iDEAL, SEPA and others). Old held orders are captured when you move them to Processing or Completed, and released when you cancel them.
- Customers keep their saved cards.
- Tick "Set up the webhook now" once: the old webhook address (`/?wc-api=wc_stripe`) is replaced by the new one.

Not included (they need WooCommerce itself): the block checkout, WooCommerce Subscriptions and Pre-Orders, Terminal (in-person payments in the WooCommerce app), "Connect with Stripe" sign-in (use API keys instead), WooCommerce inbox notes and usage tracking, and the Agentic Commerce product feed.

## Privacy and outside services
- With express buttons on product, cart or checkout pages, Stripe.js (from js.stripe.com) also loads on those pages, so Stripe can show the wallets the visitor's browser offers.
- The plugin talks to Stripe (api.stripe.com) from your server, and loads Stripe.js from js.stripe.com on the payment page of orders paid with Stripe. Stripe's privacy policy applies: https://stripe.com/privacy
- Sent to Stripe for each payment: amount, currency, order number, the customer's name, email and phone, the delivery address (name, phone, address), and your site address. For signed-in customers, a Stripe customer record is also made with their name, email, phone, username and account number.

## What it stores
- Settings in one option, `rpshop_stripe_settings`; webhook health (times of the last webhooks and the last error reason, no event contents) in `rpshop_stripe_webhook_state`.
- On orders: the Stripe payment, charge and customer IDs, whether it was captured, card brand, payment method type, Stripe fee and net amount, refund ID, and for vouchers the voucher link (Multibanco: the entity and reference).
- On customer accounts: their Stripe customer ID.
- When Stripe doesn't answer a payment request: a short retry record on the order (Stripe payment method and customer IDs, the request key and the return address), removed once the payment is settled.
- No card numbers or card data.

## FAQ
**Do I need a webhook?** Yes. Card payments complete without it, but vouchers, bank transfers and debits, and refunds and captures made in the Stripe dashboard, are only seen through it.

**A payment method doesn't show at checkout.** Check it is on in your Stripe dashboard and that it supports the store currency and the customer's country. With "Capture payments at once" off, only methods that can be captured later are offered.

**Which currencies?** Any currency your Stripe account accepts.

## Licence
GPL-3.0-or-later. Stripe, Link and the Stripe logo (the plugin icon) are trademarks of Stripe, Inc. and are not covered by this licence.
