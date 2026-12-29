# ScaleLXP DigitalOcean environments

`.do/app-spec.mjs` is the source of truth for the two App Platform apps:

- `scalelxp-dev` follows `develop` and serves the `*-dev.scalelxp.com` domains.
- `scalelxp-prod` serves the canonical production domains. The release command pins the tested application and marketing revisions to separate repository branches with push deployment disabled. Existing hosted settings change only when a production release is applied.

Every paid service and worker uses one `apps-s-1vcpu-0.5gb` container: 512 MB RAM, one shared vCPU, and 50 GB included bandwidth at $5/month. The web component is a free static site. DigitalOcean requires Redis-compatible databases to use production database plans, so development and production each use the smallest one-node managed Valkey cluster to preserve queue isolation.

Deployment secrets are read from the ignored root `.env.development` file for development and `.env.production` for production. Local processes use `.env.local` (with a temporary `.env` fallback for existing checkouts). The renderer streams the resolved JSON directly to `doctl`; it does not persist a resolved app spec.

All declared environment variables are configured at app level and inherited by the app's components. `SENDGRID_API_KEY` is intentionally visible; other credentials retain their secret type.

Bootstrap each environment from its committed template:

```sh
cp .env.example .env.local
cp .env.development.example .env.development
cp .env.production.example .env.production
cp apps/web/.env.example apps/web/.env.local
```

Do not copy hosted production credentials into either local or development files. The local web app uses `apps/web/.env.local`; DigitalOcean injects the hosted web values at build time.

Validate without making changes:

```sh
npm run do:validate:dev
npm run do:validate:prod
```

Deploy development with `npm run do:deploy:dev`. Normal pushes to develop still update dev.

## Verify an explicit release

Use a clean checkout of the revision already active on dev. Both repositories must have their intended final changes on develop. Install dependencies with Node 24, run `npx playwright install chromium` and authenticate the GitHub and DigitalOcean CLIs. The sandbox uses dev-only credentials from the ignored `.env.development` and `.env.development.local` files.

- Configure one dedicated Clerk test user with a password, TOTP and private metadata `testRun=scale-sandbox-checkout-admin`. Add only that user's ID to the existing **dev** administrator allowlist. The test operator must never be authorized on production. Keep `SCALE_TEST_ADMIN_ID`, `SCALE_TEST_ADMIN_EMAIL`, `SCALE_TEST_ADMIN_PASSWORD` and `SCALE_TEST_ADMIN_TOTP` in the private local file, readable only by the operator. Rotate both factors after any exposure.
- Keep dev mail disabled. Use a test Clerk instance, a test Stripe key and seat price, and an enabled dev webhook for completed, asynchronous success and asynchronous failure events. The suite creates new synthetic users, schools, invitations, classes, challenges and test payments. It leaves them in dev with a unique run label for investigation. Never use real student data.
- `npm run test:sandbox` checks dev only. `npm run release:rehearse` builds the web app, runs all automated checks and a new hosted sandbox matrix, then redeploys dev automatically and verifies component revisions and health. Both commands print the private evidence directory. A diagnostic retry can use `SCALE_SANDBOX_DIR` with its existing progress file. The release command always starts fresh.
- [Stripe documents limits on automated Checkout testing](https://docs.stripe.com/automated-testing). If a hosted form requires interaction, run `SCALE_CHECKOUT_ASSISTED=1 npm run release:rehearse` from a desktop. Complete each displayed sandbox order within five minutes using [a Stripe test card](https://docs.stripe.com/testing). This option also works for an explicitly requested release. Never enter a real card. The same Stripe receipts, arrival, access, roster, balance and freshness checks apply in both modes. An incomplete order blocks the release.
- For an explicitly requested production release, complete the [Spring cutover checklist](../services/platform/README.md) and stage the approved production configuration first. Run `npm run do:deploy:prod` once. It repeats both suites, checks source and configuration for drift, creates unique source branches at the tested commits, then deploys the production spec automatically. It checks all five source revisions, web, API, webhook and marketing health and reports the result. Review `release.json` for the tested and deployed versions. A failed health check requires operator investigation and the matching rollback procedure. Never switch the new code to the archived database.
- Restrict app updates and repository administration to release operators. Require the `SCALE verified production release` status on the application main branch. The command posts this status after a healthy production rollout. Keep production push deployments disabled on **both** repositories and protect the release refs where supported. Until the hosted configuration has been changed, pushes to either production source can still trigger legacy deployments. Check the live settings during cutover. No dev check authorizes a production release.

Clerk values must be different between the two hosted environment files. Add Stripe live values to `.env.production` and Stripe test values to `.env.development` before enabling checkout or registering the corresponding webhook endpoints.

Teacher and student assistants use OpenAI sessions with background polling. Leave `OPENAI_WEBHOOK_SECRET` unset for launch; no OpenAI webhook registration or delivery check is required. Enable `TEACHER_ASSISTANT_ENABLED` and/or `STUDENT_ASSISTANT_ENABLED` consistently on the API and workers after the [teacher](../services/ai/teacherChat/README.md#validation-and-rollout) and [student](../services/ai/studentChat/README.md#configuration-and-rollout) staging checks. API, worker, web, MongoDB and Valkey must be available. The app spec already sets `WORKERS_ENABLED=true`. Optional OpenAI webhook notifications can be configured later; the existing Clerk and Stripe webhook requirements are independent.

Legacy app specifications are retained in `legacy-snapshots/` with environment values redacted.
