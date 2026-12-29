# Stripe Seat Licensing

School and professor seat purchases use Stripe Checkout and signed webhooks. Use the same SCALE_WORKSPACE_ID for API and webhook processes. Session metadata preserves the original school and, when applicable, the professor. A different or missing workspace is ignored when the receiver is scoped.

Organization purchases and Clerk promotional grants use the same transactional
seat-credit service. See [organization seat credits](../licensing/README.md) for
grant metadata, duplicate protection, and the required rollout preflight.

## Required environment variables

```env
STRIPE_SECRET_KEY=sk_test_...
STRIPE_SEAT_PRICE_ID=price_...
STRIPE_WEBHOOK_SECRET=whsec_...
SCALE_APP_HOST=http://localhost:5173
```

Optional:

```env
STRIPE_SEAT_PRODUCT_ID=prod_...
STRIPE_CHECKOUT_SUCCESS_URL=http://localhost:5173/?checkout=success
STRIPE_CHECKOUT_CANCEL_URL=http://localhost:5173/?checkout=cancelled
STRIPE_PUBLISHABLE_KEY=pk_test_...
```

## Stripe Dashboard setup

1. Verify the approved one-time price on your seat product and copy the `price_...` ID into `STRIPE_SEAT_PRICE_ID`.
2. Add a webhook endpoint pointing to your webhooks service:
   - Production: `https://<webhooks-host>/v1/webhooks/stripe`
   - Local: use Stripe CLI (below)
3. Subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`
   and `checkout.session.async_payment_failed`. Only paid sessions grant access.
   A delayed failure records the failed payment without creating seats.
4. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.

## Local development with Stripe CLI

```bash
stripe listen --forward-to localhost:1340/v1/webhooks/stripe
```

Use the `whsec_...` secret printed by the CLI as `STRIPE_WEBHOOK_SECRET` in `.env`.

Trigger a test checkout completion:

```bash
stripe trigger checkout.session.completed
```

## Flow summary

- Approved teachers and platform administrators purchase seats via `POST /v1/licensing/org/checkout`.
- Invited teachers can create unlimited classrooms. Their own access is free.
- A student pass covers only the purchased classroom. A student can use the same pass when eligible to rejoin that class.
- SCALE checks for an existing pass, a reserved seat and an unreserved seat from the classroom’s balance before asking for payment.
- Manual enrollment requires an existing pass or prepaid seat. A roster entry or private link alone never pays for enrollment.
- Without coverage, students pay once through Stripe Checkout. If a seat becomes available, checkout returns 409 SEAT_AVAILABLE so the student can retry joining.
- Paid webhooks credit the selected balance or a student pass for the purchased classroom. A pending student receipt binds the account, school, room and verified roster row before Stripe Checkout opens. A repeat request reuses the same open session.
- Workers finish eligible paid enrollments even after the browser closes. The verified return endpoint can also complete pending work. A held or blocked receipt does not enroll the student. Inspect the checkout record's payment status, enrollment state and next check time separately. Never address a pending payment by charging the student again.
- If a payment deadline or closure has passed, recovery uses the original Stripe event time. Missing event evidence leaves a pending receipt for investigation. Check outstanding records before the [Stripe event retention window](https://docs.stripe.com/api/events/list) expires. Never estimate settlement time from session creation.
- The [release matrix](../../.do/README.md#verify-an-explicit-release) requires real Stripe sandbox session creation, verification and expiration. It simulates settlement and replay against the isolated API with its own signing key. Use the separate hosted checkout command for end-to-end test card payments.

## Security

Rotate any Stripe secret keys that were shared in chat or committed to version control.
