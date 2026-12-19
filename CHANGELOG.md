# Changelog

## 0.3.0
- Disputes: when a customer disputes a payment, the order goes On hold with a note and you are told; if you win it goes back to where it was, if you lose it becomes Failed (needs RP Shop 0.27.0).
- Every hour, orders still waiting for payment are checked against Stripe, so a missed webhook can't leave a paid order unpaid.
- Personal data: Tools › Export / Erase Personal Data now include the Stripe IDs kept on a customer's orders and account.
- When a refund fails at Stripe, the store and the customer get an email (as the WooCommerce plugin did). This version asks for permission to send email.
- AI tools for your agents (read only): Stripe balance, charges, a payment or an order's payment, disputes, payouts and balance transactions.
- After updating: in Shop › Settings › Payments › Stripe, tick "Set up the webhook now" and save once, so Stripe also sends disputes and voucher updates to the store.

## 0.2.0
- Local payment methods: iDEAL, Bancontact, EPS, Przelewy24, BLIK, Klarna, Afterpay / Clearpay, Affirm, Alipay, WeChat Pay, Cash App Pay, SEPA Direct Debit, ACH, Boleto, OXXO, Multibanco and the others Stripe offers. Turn them on in your Stripe dashboard (Settings › Payment methods): customers see the ones that fit their order inside Stripe's payment form, under one "Stripe" choice.
- Express checkout buttons on the payment page: Apple Pay, Google Pay, Link, Amazon Pay and other wallets your Stripe dashboard turns on. Button text, colour and height are in the settings. Saving with the buttons on registers your domain for Apple Pay.
- Vouchers and bank transfers (Boleto, OXXO, Multibanco, Konbini, bank transfer, ACH): the order waits On hold with a link to the voucher until Stripe tells the store it is paid; an expired voucher marks the order Failed.
- Orders a WooCommerce store took with the older per-method choices (stripe_ideal, stripe_sepa_debit...) are refunded and updated through this plugin too (needs RP Shop 0.26.0).
- The separate "Link by Stripe" setting is gone: Link follows your Stripe dashboard like the other methods.
- After updating: in Shop › Settings › Payments › Stripe, tick "Set up the webhook now" and save once. The webhook then also tells the store about vouchers waiting to be paid and ones that expire.
- The delivery address is now sent to Stripe with the payment (some methods, such as Afterpay / Clearpay, need it).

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
