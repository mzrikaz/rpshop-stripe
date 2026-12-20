# Test plan: RP Shop Stripe Gateway 0.7.2 (Stripe test mode)

For the store owner, before calling the port finished. Test mode only: test keys and Stripe's test cards, never live keys. Record each step as PASS, FAIL (order number + what you saw + any line from Tools › Logs) or SKIPPED (why).

## 0. Before you start
- Installed: RustPress 0.1.39+, RP Shop 0.31.0+, Stripe 0.7.2+.
- Shop › Settings › Payments › Stripe: on, test mode, test keys saved.
- Webhooks need Stripe to reach the site:
  - Public test address: tick "Set up the webhook now" and save once.
  - Local site: run Stripe's CLI on the same computer: `stripe listen --forward-to http://127.0.0.1:8080/rpshop-stripe/webhook`. Paste the `whsec_...` it prints into "Test webhook signing secret" and save. Keep it running during the tests.
- Two test products: one under 50, one over 100.

## 1. Card payments (checkout)
| Step | Card | Expect |
|---|---|---|
| 1.1 | 4242 4242 4242 4242, any future date, any CVC | Order Processing; note with the Stripe payment ID; order received page |
| 1.2 | 4000 0000 0000 0002 (declined) | Clear message; order stays unpaid; trying again works |
| 1.3 | 4000 0027 6000 3184 (3D Secure) | 3D Secure window; after approving: Processing. Failing it: unpaid, can retry |
| 1.4 | Double-click Pay on one order | One charge only in the Stripe dashboard |

## 2. Saved payment methods
- 2.1 Signed in: My account › Payment methods › add 4242... Expect: brand and last 4 only.
- 2.2 Checkout as that customer with "Save this card for future purchases" ticked on a new card. Expect: it shows in Payment methods afterwards.
- 2.3 Pay with the saved card. Expect: Processing, no card form.
- 2.4 Delete the saved card. Expect: gone here and from the customer in the Stripe dashboard.

## 3. Refunds
- 3.1 Full refund from the order screen. Expect: refund note with its ID; Stripe shows it.
- 3.2 Partial refund on another order. Expect: that amount only.
- 3.3 Refund from the Stripe dashboard. Expect (webhook): the refund appears on the order. Without a webhook, "Re-check payment with Stripe" on the order does it.
- 3.4 Failed refund: pay with 4000 0000 0000 5126 (refund fails asynchronously), then refund. Stripe fails the refund some minutes later (refund.failed / charge.refund.updated). Expect: one admin notification; one customer email; store email only if RustPress lets the plugin read the admin address; nothing recorded twice on the order.

## 4. Authorize now, capture later
- 4.1 Settings: untick "Capture payments at once". Pay with 4242... Expect: order authorized / On hold, amount held in Stripe.
- 4.2 Capture from the order screen. Expect: Processing; Stripe shows captured.
- 4.3 Capture part of another order. Expect: "Not captured" line for the rest.
- 4.4 Cancel a third held order. Expect: the hold is released in Stripe.
- 4.5 Move a held order to Processing by hand. Expect: captured in full shortly after (admin note).
- Afterwards: tick "Capture payments at once" again.

## 5. Disputes (webhook needed)
- 5.1 Pay with 4000 0000 0000 0259 (disputed). Expect: order On hold, note, admin notified.
- 5.2 In the dashboard, submit evidence with the text `winning_evidence`. Expect: dispute won; order back to its earlier status.
- 5.3 New order with 0259, evidence `losing_evidence`. Expect: order Failed.

## 6. Fraud reviews (webhook needed)
- 6.1 Pay with 4000 0000 0000 9235 (elevated risk; needs a Radar rule "Review if risk level is elevated" in test mode). Expect: order On hold with a review note.
- 6.2 Approve the review in the dashboard. Expect: back to Processing.

## 7. Vouchers and bank payments (webhook needed)
- 7.1 Turn on OXXO or Boleto in the Stripe test dashboard (Settings › Payment methods); store currency must fit (MXN / BRL), or skip.
- 7.2 Order with it. Expect: On hold with a voucher link.
- 7.3 Test mode completes or expires the voucher on its own after a short wait (per Stripe's test docs for that method). Expect: Processing, or Failed when expired.
- 7.4 SEPA Direct Debit (EUR): Expect: pending, then Processing a few minutes later.

## 8. Express buttons (a real browser with a wallet)
- 8.1 Product page (Chrome with Google Pay, Safari with Apple Pay, or Link): one set of buttons, no empty bar.
- 8.2 Cart with items: buttons show. Empty cart: none.
- 8.3 Checkout page: buttons above the form; typing a coupon hides them.
- 8.4 Pay with the wallet. Expect: order Processing in the customer's account (or as guest).
- 8.5 Phone width: buttons fit, at least 44 px tall.
- 8.6 Apple Pay needs a public https address: settings save registers the domain; check Stripe › Settings › Payment method domains.

## 9. Webhooks, catch-up and health
- 9.1 Stripe settings screen shows the last verified webhook after any test payment.
- 9.2 Stop the CLI (or disable the endpoint), pay once, restart. Expect: within about 70 minutes the hourly order check updates the order (or right away with "Re-check payment with Stripe"). With only the CLI, Stripe has no endpoint to list missed events from, so the hourly order check is what fixes it.
- 9.3 Public address only (webhook made with "Set up the webhook now"): disable the endpoint in Stripe; within a day expect the admin notice that the webhook is turned off. Local site: SKIP.

## 10. Level 3 (US stores)
Needs a Stripe account in the US. On a test copy with shop country United States, pay by card; the charge in the dashboard should list the products. If Stripe refuses Level 3, the payment must still go through. SKIP on this site (account is in GB).

## 11. Moved from WooCommerce
On a copy of a WooCommerce store that used WooCommerce Stripe Gateway:
- 11.1 Stripe settings show keys "from WooCommerce" without retyping.
- 11.2 A customer who had saved cards sees them in My account › Payment methods. If not, report it: the old customer key `wp__stripe_customer_id` may not be passed on by RustPress.
- 11.3 Refund an old WooCommerce order from the order screen. Expect: it works.

## 12. Personal data
Tools › Export Personal Data for a test customer's email: Stripe IDs listed. Erase: stored Stripe customer IDs removed from orders and account; payment IDs kept for refunds.

## Report back
Send the list of results with order numbers. Every FAIL comes to the plugin developer to fix in a new version.
