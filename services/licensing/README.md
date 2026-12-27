# School and professor seat credits

Read the [spring deployment checklist](../platform/README.md) before starting a fresh database. New schools and invitations are managed in [Platform administration](../../apps/docs/guides/platform-administration.md). Clerk administrators receive no automatic teaching access. A live member needs the school-specific private invitation marker. The one-time migration in the spring checklist preserves existing teacher affiliations without sending invitations or copying balances.

## Funding and credits

The school default is copied to the classroom on creation. Shared classrooms use the school's balance. Professor-funded classrooms use the owner's balance. Student-paid classrooms bypass prepaid seats. Existing passes take priority. In prepaid modes a matching email reservation takes precedence over a floating seat. Manual enrollment requires coverage. Release credits the original seat pool and transfer requires access to both classrooms and the same pool.

Approved teachers can purchase and reserve shared seats. In professor mode, the server resolves the professor from the authenticated teacher. Only an authenticated platform administrator may select a different approved teacher. Billing supports all prepaid modes still in use. Changing the default leaves existing classes unchanged.

Use the console for manual credits. A positive integer and a reference unique within the school are required. The transactional credit service records each organization, source and reference once, including Stripe checkout sessions. A retry for another quantity or balance conflicts. The legacy signed Clerk private metadata grant applies only to a shared balance. Keep old grants on archived schools.

Teacher Management shows the selected balance's platform credits. Reversing a grant deducts its full quantity only if the pool has enough unused and unreserved seats. The transaction retains the credit, reversal time and actor. A repeated reversal makes no further deduction. A reversed reference cannot be used again. Stripe and Clerk credits are ineligible.

## Classroom closure rollout

1. Use the transaction-capable database described below. Drain old classroom,
   challenge, email and checkout writers before switching versions. Replace all
   API and worker instances together. Confirm the app uses the same classroom
   time zone for scheduling and displaying deadlines.
2. On a staging copy, run `node scripts/protect-vault.js` with the intended
   MongoDB and Spaces configuration. This inventories references and checks
   object permissions without changing them. A nonzero exit indicates public
   objects, unresolved storage references, external reports or lookup failures.
   Review the reported file IDs and every independent classroom or organization
   copy. Resolve missing keys and external report access with the provider.
3. Release the authenticated Vault download path and web client together. With
   the intended bucket verified, run `node scripts/protect-vault.js --apply`
   to make the matching organization Vault objects private. Each shared key is
   processed once. Rerun the inventory. The script cannot change third-party
   export links, bucket policies, cached objects or copies already downloaded.
4. Before enabling closure for learners, check the origin and CDN from a signed-out
   browser, purge any public cache entries and verify an old bookmark fails.
   Confirm an enrolled learner can use the new Vault download in read-only mode
   and loses access when access is turned off. Verify copies shared with another
   authorized class are still accessible there. Repeat on the target environment.
5. Verify one test grant, one scheduled opening and a delayed payment confirmation.
   Check signed checkout events for completed and asynchronous payments. A
   checkout after the grace period is held as a pass for the purchased classroom.
   A browser return beyond the grace period waits for the signed event timestamp.

## Rollout preflight

MongoDB **6.0 or newer**, configured as a replica set or sharded cluster with
transactions, is required. Local standalone MongoDB is insufficient. Transaction
tests use a one-member in-memory replica set (MongoDB 7.0.14 by default).

Before starting the new API/webhook version or running a non-dry Clerk sync:

1. Stop/drain the old webhook handlers and checkout processing; keep incoming
   webhooks retryable during the cutover. Do not overlap old and new writers.
2. With environment variables pointing at the target database, run:

   ```bash
   npm run audit:seat-credits
   ```

   This read-only audit disables automatic indexing/collection creation, executes
   a read transaction, checks the MongoDB version, and lists duplicate active
   pools, duplicate active email reservations, and unfinished organization purchases.
   A failing preflight exits nonzero. The reservation index now uses MongoDB's
   supported active-status filter in place of the previous unsupported `$ne` filter.
3. Reconcile every reported duplicate pool and ambiguous unfinished purchase
   against existing balances and Stripe payment records. Do not blindly add or
   sum balances. For a purchase already credited by the old code, preserve its
   balance and mark the checkout completed after verification; an unpaid/expired
   checkout needs resolution before proceeding. The audit makes no repairs.
4. Rerun the audit until `ready` is true, then start the new version with automatic
   index creation enabled (the repository default). Confirm creation of
   `unique_active_org_seat_pool` on `seatpools` and
   `unique_organization_seat_credit` on `seatcredits` before sending grants.
   Index conflicts must be resolved; do not drop uniqueness constraints.
5. Grant a small allocation to a test organization, replay the same event, and
   confirm that the total increases only once. Verify enrollment and seat release.

Existing completed Stripe checkout records remain authoritative: replaying them
does not backfill or re-add seats. No historical balance migration is performed.
New credits use the Stripe checkout session ID. If marking checkout completion
fails after a credit commits, a retry finds the credit and only finishes the
checkout record. The audit lists such purchases separately as retryable.

Do not delete credit records or completed checkout records while the organization
exists: they provide permanent replay protection. Watch webhook failures and
`Clerk seat grant skipped` diagnostics after rollout. If rolling back, pause seat
writers first; the old Stripe handler does not understand the credit ledger.
