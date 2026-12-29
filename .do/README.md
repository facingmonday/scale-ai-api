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

- Configure one dev-only Clerk test administrator with password, TOTP and private metadata `testRun=scale-sandbox-checkout-admin`. Include that user in the dev administrator allowlist only. Store `SCALE_TEST_ADMIN_ID`, `SCALE_TEST_ADMIN_EMAIL`, `SCALE_TEST_ADMIN_PASSWORD` and `SCALE_TEST_ADMIN_TOTP` in the ignored, owner-readable local file. The operator must pass MFA on the deployed dev site.
- Reserve 19 synthetic dev Clerk users by setting `SCALE_SANDBOX_COHORT` to a persistent test label matching eight lowercase hex digits, a hyphen and one lowercase hex digit. Keep it in the ignored local file. The suite creates missing identities under `+clerk_test@example.com` and checks the cohort tag on each login. Reusing logins avoids exhausting Clerk's dev account limit. A fresh run uses a new workspace, schools, classrooms, orders, enrollments and balances.
- Run `npm run test:release-matrix` for a standalone check. Run `npm run release:rehearse` for the full dev release process. It requires the web build, the entire automated suite, all nine browser cases, the interrupted return and the cross-school purchase, and 17 distinct verified Stripe sandbox Checkout Sessions. It then redeploys dev automatically and checks health and revisions. Either command prints a private directory for evidence. Standalone results cannot be reused to release.
- The matrix uses the deployed dev web app and Clerk, the matching SCALE API from this checkout, a temporary MongoDB replica set and a run-specific queue namespace on local Redis. Run Redis on loopback port 6379. Keep dev mail disabled. The API creates real Stripe test sessions. The runner checks the active price, dev webhook subscriptions, quantity, purchaser, school, funding destination, roster requirement and return URLs. It expires each session unpaid. No hosted card form is opened.
- The runner simulates payment only inside the local process. Signed events use a fresh secret and the normal Stripe webhook handler. Every event is delivered twice. The status lookup sees the simulated receipt and the ordinary enrollment logic runs. No synthetic confirmation reaches the deployed backend. Temporary Clerk schools are removed after verification. The actual Stripe sandbox sessions remain expired. `verified.json` records the per-case results and session fingerprints without checkout URLs or credentials.
- Run `SCALE_CHECKOUT_ASSISTED=1 npm run test:sandbox` for a separate real hosted test before each semester, after changes to billing, enrollment or Stripe, and periodically between releases. Enter [Stripe test cards](https://docs.stripe.com/testing) only. This uses the hosted dev API, retains the synthetic schools for investigation and verifies real sandbox completions. The unattended hosted variant is `npm run test:sandbox`. [Stripe documents limitations on automated Checkout](https://docs.stripe.com/automated-testing). A hosted test is separate from release authorization.
- For an explicitly requested production release, complete the [Spring cutover checklist](../services/platform/README.md) and stage the approved production configuration first. Run `npm run do:deploy:prod` once. It repeats both suites, checks source and configuration for drift, creates unique source branches at the tested commits, then deploys the production spec automatically. It checks all five source revisions, web, API, webhook and marketing health and reports the result. Review `release.json` for the tested and deployed versions. A failed health check requires operator investigation and the matching rollback procedure. Never switch the new code to the archived database.
- Restrict app updates and repository administration to release operators. Require the `SCALE verified production release` status on the application main branch. The command posts this status after a healthy production rollout. Keep production push deployments disabled on **both** repositories and protect the release refs where supported. Until the hosted configuration has been changed, pushes to either production source can still trigger legacy deployments. Check the live settings during cutover. No dev check authorizes a production release.

Clerk values must be different between the two hosted environment files. Add Stripe live values to `.env.production` and Stripe test values to `.env.development` before enabling checkout or registering the corresponding webhook endpoints.

Teacher and student assistants use OpenAI sessions with background polling. Leave `OPENAI_WEBHOOK_SECRET` unset for launch; no OpenAI webhook registration or delivery check is required. Enable `TEACHER_ASSISTANT_ENABLED` and/or `STUDENT_ASSISTANT_ENABLED` consistently on the API and workers after the [teacher](../services/ai/teacherChat/README.md#validation-and-rollout) and [student](../services/ai/studentChat/README.md#configuration-and-rollout) staging checks. API, worker, web, MongoDB and Valkey must be available. The app spec already sets `WORKERS_ENABLED=true`. Optional OpenAI webhook notifications can be configured later; the existing Clerk and Stripe webhook requirements are independent.

Legacy app specifications are retained in `legacy-snapshots/` with environment values redacted.
