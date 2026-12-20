# Changelog

## 0.7.2
- Card refunds that fail at Stripe after being accepted are now noticed: Stripe reports these with newer refund events (refund.failed, refund.updated), which the store now handles. You are told, and the customer gets the failed-refund email.
- Refund, dispute and fraud review updates are retried when Stripe can't be asked about them right away (busy, no answer), instead of being skipped.
- The AI tool for Stripe balance entries showed refunds and other negative amounts as blank; they now show with a minus sign.
- After updating: in Shop › Settings › Payments › Stripe, tick "Set up the webhook now" and save once, so Stripe sends the new refund events. Until then the daily health check tells you the webhook needs updating.

## 0.7.1
- Fixed: the Stripe settings and the store health check always said no webhook had arrived, although webhooks were received and handled. The webhook record is now kept (up to 30 days, renewed by each webhook), so the status, the daily health notice and the AI status tool show the last one.

## 0.7.0
- An empty cart page no longer downloads Stripe's script (no express buttons can show there).
- Level 3 card data for US stores, as the WooCommerce plugin sends it: card payments include the order's products, quantities, tax, discounts, shipping and ZIP codes, which can lower card fees for business and purchasing cards. Sent only when the shop's country is the United States (Shop › Settings › General) and the payment is a card. If Stripe refuses it (accounts without Level 3), the payment goes through without it. Needs RP Shop 0.31.0.
- Declared again as the replacement for WooCommerce Stripe Gateway (RustPress 0.1.39 lets RP Shop hand that name to this plugin): it owns the old plugin's settings directly and no longer asks for permission to read all site settings. Needs RustPress 0.1.39. A failed refund is still shown in the admin's notifications; the extra email to the site's admin address is sent only if RustPress lets the plugin read that address.

## 0.6.0
- My account › Payment methods: customers can add a card (or a bank debit such as SEPA, when on in your Stripe dashboard) without buying. Saved bank debits, Link and other reusable methods now show there next to cards. The payment page still offers saved cards. Needs RP Shop 0.30.0.
- No second charge for the same purchase: a customer who pays, loses the answer and places the same order again within two minutes is shown the paid order ("you were not charged again") instead of paying twice.
- Missed webhooks are caught up: every hour the store asks Stripe for events it failed to deliver (payments, refunds, disputes, fraud reviews) and handles them. This also works on a local test site.
- New setting "Business name in wallets" (the old plugin's Statement Descriptor): the name shown in Apple Pay and Google Pay sheets. Moved stores keep the one they had.

## 0.5.0
- Fraud reviews: when Stripe Radar holds a payment for review, the order goes On hold with a note and you are told. When you approve it in Stripe, the order goes back to Processing; if you refund it there, it stays on hold for you to decide. Needs RP Shop 0.29.0.
- New "Re-check payment with Stripe" button on pending, failed and on-hold orders: reads the payment from Stripe now and updates the order, for when a webhook was missed.
- Store health: the Stripe settings show how the webhooks are doing (the last one handled, or why the last one failed) and whether your Stripe account needs details. Once a day you are told if Stripe needs account details, the webhook is missing, turned off or points elsewhere, or webhooks keep failing. You are also told when Stripe stops answering the store.
- New AI tool account_summary (read only): the Stripe account's state and the webhook health.
- After updating: tick "Set up the webhook now" in the Stripe settings and save once, so Stripe also sends fraud reviews.

## 0.4.2
- Express buttons show sooner:
  - Stripe's script now loads at the top of the page under one fixed address, so the browser keeps its copy between pages and after plugin updates, and themes with instant page changes (such as Brisk) don't load it again on each product.
  - The price is asked from the shop at the same time as Stripe checks the wallets, instead of after.
  - A product or cart seen in the last 2 minutes shows its buttons straight away while the price is checked again behind them. The shop still checks the total when the customer pays.
- The payment page's card form waits for Stripe's script when a theme with instant page changes opens it, and sets itself up again when you come back with the Back button.

## 0.4.1
- Fixed: on themes that change pages without a reload (such as Brisk), the express buttons could show twice, each with an empty red bar under it.

## 0.4.0
- Express buttons (Apple Pay, Google Pay, Link and the other wallets your Stripe dashboard turns on) on product pages, the cart page and the checkout page, each switched on or off in the settings. The wallet gives the address, email and phone; RP Shop adds shipping and tax for that address and makes the order, then the payment goes through. Needs RP Shop 0.28.0.
- Express buttons pay the full price: coupons are used through the normal checkout, and the checkout's buttons hide when a coupon is typed. A line under the buttons links to your terms page (when you have one).
- Signed-in customers' express orders go to their account. Guests can use them when guest checkout is on; no account is created.
- Stores moved from WooCommerce keep the button places they chose there.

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
