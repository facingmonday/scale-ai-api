# Spring deployment checklist

The web console is in `apps/web` at `/platform`. The separate demo admin app has no production privileges. See [school administration](../../apps/docs/guides/platform-administration.md) for the workflow.

The **Teacher Management** directory at `/platform?teachers` reads live Clerk memberships and pending invitations for the current workspace. The local demo admin app links to that page using `VITE_SCALE_APP_HOST` (default `http://localhost:5173`). Sign in to the web app with an allowlisted account and MFA. The demo app does not handle Clerk credentials.

Suspending a membership sets the private boolean `scaleTeacherSuspended` in Clerk. Restoration clears the suspension without granting a new approval. Check that suspending a teacher at one school leaves their other schools accessible, blocks new assignments and preserves existing classrooms. Verify that revoking access requires an ownership transfer first.

## Prepare and rehearse

- Verify an independent encrypted backup of the existing database by restoring it to an isolated environment without workers, outgoing messages, payments or real webhooks. Preserve related private files, Clerk identifiers and payment records according to the existing retention policy. Retain the previous release and configuration for recovery.
- Start with an empty MongoDB 6+ replica set database. The DigitalOcean app spec defaults to `scale_dev_spring_2027` and `scale_prod_spring_2027`. Check the generated spec before deploying. Set `SCALE_DATABASE` to override the generated name. Processes outside the app spec use `MONGO_DB` directly. Never run this version against the archive. Keep the archived database intact. Carry forward only approved teacher affiliations using the steps below. Leave students, balances, classrooms, webhooks and pending jobs in the archive.
- Use the same new `SCALE_WORKSPACE_ID` on API, webhook handlers and workers. Use separate nonproduction and production Clerk, Stripe and queue environments. The workspace scopes Clerk schools, Stripe session metadata and queue names. Use an isolated queue store if other processes also write there. Keep historic uploads private, with separate storage or an isolated namespace for new files.
- Configure Clerk for individual sign-in with MFA. Enable organizations, disable user organization creation, public discovery and automatic enrollment by domain. Use the least-privileged `org:member` role without directory, invite, role management, member management or organization management permissions. Ensure school sizes fit the Clerk plan. Verify invitation acceptance in the hosted account portal and return to the app. Existing teachers reuse their sign-ins. Use invitations for new teachers only. Avoid a bulk user sync.
- Set the server secret `SCALE_PLATFORM_ADMIN_USER_IDS` to the approved comma-separated Clerk user IDs. Empty disables platform access. Use standard Clerk session tokens with second-factor verification age (`fva`). Test a fresh two-factor login. Check the administrator list before launch and on personnel changes. Removing an ID requires updating and restarting all servers and workers.
- Use the [seat audit](../licensing/README.md) against the selected database. Verify that no archived school appears, even when selected in an existing Clerk session. Create two test schools and two teachers in one. Test same-school denial, assignment, revocation, a roster-restricted link, each payment mode, a signed test checkout retry, a grade edit and the administrator activity record.

## Retain approved teachers

Run `node scripts/snapshot-teachers.js --environment dev` or use `--environment prod` to preview counts from that environment's Clerk instance. The script reads every page of unscoped legacy schools and includes existing school administrators (the legacy teacher role) and approved teacher memberships. It excludes suspended memberships and students. A teacher can have several affiliations.

Add `--stage` to save the exact school, user and membership IDs as `SCALE_TEACHER_MIGRATION` in the ignored deployment file. The command never sends invitations or modifies Clerk. Run the preview again before cutover. It reports a matching snapshot when unchanged. If the roster changed, review the differences and replace the staged value before migrating. Keep these files private. Use the same Clerk instance as the corresponding legacy environment and verify there is room for the new schools.

On startup with this secret, the API checks the workspace and database, rechecks each source membership in Clerk, and creates private schools with the original names and separate identifiers. Each school starts with shared funding and no seats. Set the school's policy before creating classes. Teachers receive school-specific member access directly, without an invitation or platform privileges. The original schools remain unchanged. The migration runs before template provisioning and server readiness. If provisioning fails, correct the error and restart with the same snapshot.

Check the `teachermigrations` collection in the target database for one result per affiliation. Review any `source-inactive` or `suspended` results and verify retained memberships in Teacher Management. Completed entries prevent a restart from undoing later revocations. Remove the migration secret from the deployment file and app settings after verification. Keep the ledger. Never enable the snapshot on the archive.

## Switch releases

Pause enrollment and purchases. Drain writes, scheduled tasks and webhooks on the old release. Reconcile pending and delayed payments against the old ledger. Capture and verify the final archive. Retire the old workers before switching API, workers, webhooks and web client together. Check indexes, starter templates, seat balances, private file access and callback destinations. Test access with dedicated accounts before inviting faculty.

For rollback, stop writes and workers first. Keep spring data intact. Point the previous release at its matching database, queues and webhook configuration. Reconcile payments and any changes since cutover before reopening. Never replay one semester's events into another.

## Access records

The server validates allowlisted identity and MFA on each support request. The organization and classroom headers identify a target and confer no privileges. The API records the actor, method and path, school, classroom where applicable, target and HTTP outcome in `platformevents`. Requests fail closed if the initial audit write fails. A missing outcome can indicate an interrupted request. Restrict audit collection access, review unusual activity and apply the institutional retention policy. Gradebook changes also retain the acting user's identity.
