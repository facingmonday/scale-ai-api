# Semester release checks

## Baseline

On December 16, 2026 the active DigitalOcean deployments were scalelxp-prod at ad7b3ad and scalelxp-dev at 3de27b5. Recheck active component commits before deploying. Local changes to shared economics, store creation and worker recovery are dependencies of this checkout. Review the combined diff, including new source files. Exclude local output, rosters, reports and environment files.

1. Run `npm test`, `npm run build:web` and `npm run docs:build`. The package test command uses disposable MongoDB instances. The separate manual automation script under test/ uses local environment configuration and is outside that suite.
2. On an unchanged course run the following with read-only MongoDB access before deployment. Save the aggregate output in approved private storage. Replace all three arguments with the target database name and verified IDs.

   ```sh
   node scripts/reconcile-historical-grades.js --database DB --organization ORG_ID --classroom CLASSROOM_ID
   ```

   The script compares active students under the previous participation rule and the candidate rule on the same data. It makes no writes. Exit 2 indicates a point difference. Investigate differences by classroom using the gradebook comparison download, which also covers removed enrollments. Do not backfill timestamps. The fall baseline covered 287 enrollments, 24 challenges and 4,303 graded cells. Both totals were 17,445 points with matching digests and zero changed cells.
3. Check replica set transactions and MongoDB 6+ support for the roster partial index. Inspect existing classroom/email indexes and duplicate active addresses before creating indexes. Resolve conflicts explicitly. Never drop a live index automatically. Check the worker recovery index instructions and activity rollout in services/studentActivity/README.md. Preserve existing grading and notification settings.

## Stage on development first

Deploy the reviewed revision to the shared development environment only after release approval. Verify API, web, webhooks and workers report the intended commit. Use fictional data and a Blackboard test course.

- Time a new instructor from template selection through clean import. Target under ten minutes. Reimport twice, including a claimed seat, then exercise a conflict, missing ID and seat shortage.
- Start two student accounts and create stores. Submit and revise with email disabled. Lock, calculate and release one challenge. Leave another missing. Review deadline versus actual lock, late submissions, a reset, an adjustment and an excuse. Time a gradebook lookup through viewing saved answers. Target under 30 seconds. Verify the student cannot see private notes, another student's answers or unreleased results.
- Check the 1,000 by 100 grading integration test. Import a fresh test-course file, preview and map existing columns. Include a zero, fractional adjustment, duplicate ID, pending grade and an untouched unrelated column. Upload without spreadsheet edits. Compare the re-downloaded file by username and column ID. Require exactly the reviewed changes.
- Check worker recovery, student store creation, classroom totals and existing CSV downloads. Stop on any unexpected change, failed transaction, duplicate seat or unexplained grade difference.

## Production and rollback

With release approval and the development checks complete, promote the same reviewed revision across components. Repeat the read-only comparison immediately. Compare pre-release and post-release hashes for unchanged courses and investigate any differences before enabling grade transfers. Monitor request latency, submission failures, worker queues and receipt status. If needed, stop the rollout and redeploy the previous matched component revisions. Preserve new activity, enrollment identifiers and grade records. Reconcile any writes made during the transition before retrying.
