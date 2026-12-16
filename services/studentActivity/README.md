# Student detail activity

The instructor page keeps identity, enrollment, store/current ledger, challenge activity,
the recorded activity log, and the existing danger zone on one page.

## API

- `GET /v1/admin/students/:studentId/challenge-activity?classroomId=…` returns all
  published, opened challenges (excluding setup/week zero), participation counts,
  the classroom timezone/metric definitions, and canonical completed ledger inputs.
- `GET /v1/admin/students/:studentId/challenge-activity/:challengeId?classroomId=…`
  returns `data` with answers/default comparison, description, result narrative,
  and the latest 50 recorded timeline events. Older history remains in the activity log.
- `POST /v1/student/challenges/:challengeId/view` accepts an empty body. The server
  authorizes enrollment/visibility and derives identity and timestamps. It atomically
  upserts first/last views and the single first-view event.
- `DELETE /v1/admin/decisions/student/:studentId?classroomId=…` implements the existing
  Reset Decisions button's contract. It checks classroom authorization/enrollment,
  rejects active calculation work, preserves the initial ledger and dated audit history,
  and transactionally removes current decisions/values/results/view tracking with a reset event.

Instructor endpoints require organization admin middleware and classroom authorization.
All query sources are scoped to organization, classroom, and student. Student activity
continues to expose only the existing safe receipt/job history, with release restrictions
unchanged. Internal lifecycle/participation fields are excluded from default challenge reads.

## Evidence and semantics

Student decision writes and their audit snapshots commit in the same MongoDB transaction.
This includes creation, not only updates, so MongoDB must support transactions. There is
no nontransactional fallback. Receipt delivery remains outside the transaction; linked
receipts are deduplicated in instructor activity only.

Lifecycle history is embedded in the same atomic Challenge save as its state transition.
Scheduled dates are not actual timestamps. Closing submissions and applying a missing-
decision policy are separate instants. The policy/eligible missing-student roster is
snapshotted before processing; the applied timestamp commits when result calculation
closes the challenge. Skip reconciliation rechecks decision presence after closure and
uses an organization-scoped idempotency key. The simulation recovery sweep repairs
unreconciled runs; canceled/reopened work cannot become a confirmed skip.
Reopening archives the previous run's policy and roster alongside its earlier lifecycle
history. A later view after reset creates a new first-view record without erasing the old event.

Historical records are not backfilled. Missing generation metadata is Unknown. Missing
view/submission timestamps are Not recorded. Historical skipped classifications are
explicitly inferred only with enrollment evidence and no contradictory work. Recorded
resets invalidate earlier participation evidence while preserving timeline history.

The ledger uses configured metric aggregation and sequence order, including completed
unreleased results. Pending/failed decisions and draft replacement evaluations do not
contribute. Initial balances provide fallback values, never repeated cumulative additions.

## Rollout

1. Verify transaction support in the target MongoDB environment.
2. Run `node scripts/ensure-student-activity-indexes.js` to review the additive operation,
   then run it with `--apply` in the deployment environment. No activity is synthesized.
3. Review `node scripts/ensure-worker-recovery-indexes.js`, then run it with
   `--database <target-db> --apply` using the target environment's credentials.
   For production, the database is `scale_prod`; local production credentials can
   otherwise default to the legacy `scale` database. This adds only the partial
   dispatch-reservation index. The existing `status` index covers the other branch
   of both recovery queries. Use `--database <target-db> --check` for read-only
   verification that the index exists and neither query uses a collection scan.
4. Deploy the backend and workers before the frontend. Keep workers on the matching
   version so policy snapshots and skip recovery are available together.
5. Deploy the frontend. Existing history remains readable and explicitly incomplete.
6. Monitor `Student challenge activity failed`, `Skip activity recovery failed`,
   reporting endpoint latency, and submission failures. View-write failures do not
   block student work; audit-write failures roll back submission changes safely.

Simulation dispatch and skip reconciliation share a serial recovery cycle. A healthy
cycle waits 15 seconds after completion; failed cycles back off from 30 seconds up
to five minutes and reset after success. Discovery queries have a five-second MongoDB
execution limit. Per-item failures remain logged and cause backoff after the other
items are attempted; expected dispatch-lock contention does not count as a failure.
`Simulation recovery failed` includes `retryInMs` for diagnosing the current delay.

The current page's Remove/Delete confirmations are retained. Permanent classroom,
challenge, and account deletion clean up the new tracking collections; enrollment
removal retains historical evidence.

## Checks

Use disposable replica-set test databases, never a deployed database:

```sh
MONGOMS_VERSION=8.0.15 node --require ./test/helpers/env.js --test --test-concurrency=1 --test-force-exit services/studentActivity/*.test.js services/decision/decision.atomic.integration.test.js
npm run build:web
```
