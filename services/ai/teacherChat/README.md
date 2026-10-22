# Read-only teacher chat

The teacher assistant analyzes rounds and student results and creates debriefs in a private conversation. It writes only `TeacherChatConversation` and `TeacherChatRun` records. The [student assistant](../studentChat/README.md) reuses the transport, execution engine and panel with separate permissions, collections and capacity. Automation tasks, saved challenge debriefs, and vault are independent.

## Enablement

Deploy the API, worker, and web app together. Sessions with background polling are the default execution path; no OpenAI webhook endpoint or signing secret is required to launch. The server-controlled `TEACHER_ASSISTANT_ENABLED` flag defaults to false. Set it consistently on the API and workers only after staging validation. No frontend flag or API key is needed in the browser.

| Variable                           | Default / purpose                                                                            |
| ---------------------------------- | -------------------------------------------------------------------------------------------- |
| `OPENAI_API_KEY`                   | Server application key with `api.agents.read`, `api.agents.write`, and `api.responses.write` |
| `OPENAI_WEBHOOK_SECRET`            | Optional signing secret; leave unset for polling-only operation                              |
| `TEACHER_ASSISTANT_ENABLED`        | `false`                                                                                      |
| `TEACHER_ASSISTANT_MODEL`          | `gpt-6-astra`; applies to newly created sessions                                             |
| `TEACHER_ASSISTANT_CONCURRENCY`    | `2` active provider turns across workers; range 1–10                                         |
| `TEACHER_ASSISTANT_MAX_SECONDS`    | `1200` execution seconds; range 60–7200                                                      |
| `TEACHER_ASSISTANT_MAX_TOOL_CALLS` | `40` calls per turn; range 1–80                                                              |

The DigitalOcean app-spec generator propagates these settings. The SDK transport uses the documented `/v1/agents/sessions` REST endpoints with `OpenAI-Beta: agents=v1`. The existing OpenAI SDK's custom request methods support this contract; no global SDK upgrade is necessary.

Optionally configure `POST /v1/webhooks/openai` on the webhook host and set `OPENAI_WEBHOOK_SECRET` there. Subscribe to `agent.session.created`, `agent.session.action_required`, `agent.session.in_progress`, `agent.session.idle`, and `agent.session.failed`. Preserve the raw JSON body for signature verification. Without a secret, this endpoint returns `404` (disabled); assistant APIs and workers remain available. Signed webhooks only advance a pending run's next poll and never replace polling. The worker reads current provider state rather than trusting event order or interpreting `idle` as success.

New collection indexes enforce a single conversation per organization/classroom/teacher, a single active run per conversation, unique client submission IDs, and unique execution slots for the global concurrency cap. Ensure the model indexes finish building before enabling traffic. Deployments with Mongoose automatic indexing disabled must explicitly run `createIndexes()` for `TeacherChatConversation` and `TeacherChatRun`.

## HTTP interface

All routes below require Clerk authentication, `x-classroom`, active teacher enrollment, and membership as an administrator in the classroom's organization. Each resource is private to its requesting teacher.

- `GET /v1/ai/teacher-chat/`: latest 50 runs, oldest first, plus `before` for older history.
- `GET /v1/ai/teacher-chat/rounds?page=1`: paginated round options and the latest round with results as `defaultRoundId`.
- `GET /v1/ai/teacher-chat/rounds/:challengeId`: scoped round context.
- `GET /v1/ai/teacher-chat/students?query=Alex&page=1`: paginated names/student numbers; optional `studentId` resolves selected-page context.
- `POST /v1/ai/teacher-chat/messages`: `{prompt, clientMessageId, context: {challengeId?, studentId?}}`. `clientMessageId` is a UUID reused for retries of exactly the same request. Returns `202 {run}`; a different request during an active turn returns `409`.
- `GET /v1/ai/teacher-chat/runs/:runId`: current run snapshot.
- `GET /v1/ai/teacher-chat/runs/:runId/events`: SSE full snapshots; reconnect retrieves current state. The current panel uses polling with reconnection backoff.
- `POST /v1/ai/teacher-chat/runs/:runId/cancel`: request cancellation. It remains active until the provider confirms a terminal outcome.

Run states are `queued`, `working`, `cancelling`, `completed`, `failed`, and `cancelled`. Clarifying questions are completed assistant turns; the teacher responds with a new message.

## Recovery and data boundaries

MongoDB is the durable outbox. On startup and every three seconds, the Bull worker sweeps due runs and retrieves their saved OpenAI sessions, turn outcomes and required actions. This drives tool execution, completion and cancellation without browser activity or webhook delivery, including runs accepted while Redis was unavailable. Keep the worker process running (`WORKERS_ENABLED=true`) with MongoDB and Redis/Valkey available. Provider errors retry with backoff. Per-run database leases prevent competing workers from executing the same tick. Tool results are saved before acknowledgement and replayed by turn/call ID after a disconnect.

Follow-up input uses a saved idempotency key. Initial session creation is never blindly retried: an ambiguous response is reconciled by a run identifier in session metadata. If a successful session listing still cannot locate the initial request by the execution limit, the run fails. A provider outage during cancellation leaves the run pending until the provider can confirm it stopped.

The agent has only six application functions: list rounds, read round details, find students, read student results, summarize a round, and compare students. The runtime has no sandbox, external web tools, database query interface, or mutation functions. Every data tool rechecks authorization and injects classroom/organization scope. Tool data is treated as untrusted content. Class summaries use dynamic metric definitions; comparison direction comes from `leaderboardSortDirection`. Student details are paginated and omit emails and authentication data.

Chat records include prompts, responses, and the tool results needed for recovery. OpenAI also retains session state; the Agents API currently supports US residency and is not Zero Data Retention eligible. Include these new collections and provider sessions in the institution's retention/deletion procedures. This release adds no automatic deletion or shared report publication.

## Validation and rollout

Run:

```sh
node --require ./test/helpers/env.js --test --test-concurrency=1 --test-force-exit services/ai/teacherChat/provider.test.js services/ai/teacherChat/teacherChat.integration.test.js test/helpers/teacherChat.test.js
node --require ./test/helpers/env.js --test --test-force-exit services/webhooks/openai/openai.test.js test/helpers/appSpec.test.js
npm run build:web
```

The integration tests use an isolated MongoDB memory server, synthetic records, and a deterministic provider. They cover authorization, read-only data access, metric direction, empty/incomplete results, submission deduplication, session recovery, cancellation, and worker leases with the webhook secret unset. Polling tests exercise the worker sweep through tool calls and a completed answer without browser requests or webhook events. Deployment tests allow both assistants without a secret; webhook tests verify the disabled endpoint cannot change run state. UI tests cover restoration, classroom switching, context, duplicate sends, and keeping work alive when the panel closes.

Staging teacher-account smoke procedure:

1. Leave `OPENAI_WEBHOOK_SECRET` unset and do not register an OpenAI webhook. Verify Agents API access with the server key, Redis workers, and the new indexes; enable the feature for the staging API and workers.
2. Sign in as a teacher with a completed synthetic round. Open the side panel on the round page and select **Analyze this round**, then **Create a debrief**. Confirm source links and metric direction against the round's records.
3. Ask about one named student, then all students. Check duplicate-name clarification, pagination, missing submissions, and a preliminary debrief for an unfinished round.
4. Close the browser while a task works, reopen, and confirm the same run and answer appear. Restart the worker during a tool call; verify no duplicate question or result.
5. Stop a task and confirm provider cancellation. Verify a student account and a second teacher cannot retrieve the first teacher's run.
6. Compare domain collections before/after to confirm no changes. All preceding checks must pass using polling alone.

If enabling optional webhooks later, deploy the webhook handler, configure its signing secret and subscription, then deliver a signed test event and a duplicate. Confirm both are acknowledged and advance only the existing run; unsigned events must be rejected. Webhook setup and delivery verification are not launch gates for polling-only operation.

Rollback: set `TEACHER_ASSISTANT_ENABLED=false` on API and workers. New requests are rejected and workers cancel outstanding work. Keep workers running long enough to confirm cancellations. Existing private history remains stored.

References: [Agents API](https://developers.openai.com/api/docs/guides/agents-api/overview), [function tools](https://developers.openai.com/api/docs/guides/agents-api/tools/functions), [session events](https://developers.openai.com/api/docs/guides/agents-api/sessions/events), [webhooks](https://developers.openai.com/api/docs/guides/agents-api/sessions/webhooks).
