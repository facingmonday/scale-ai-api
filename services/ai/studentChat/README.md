# Read-only student assistant

The student learning assistant explains published challenge variables, coaches open-challenge decisions, and analyzes the student's own saved decisions and released results. It shares the teacher assistant's Agents transport, durable execution, recovery and panel components, with separate student collections, sessions, tool definitions and concurrency capacity.

## Boundaries and defaults

- Coaching explains methods and tradeoffs without prescribing final submission values. The student makes and submits their own choices.
- Five tools can list visible challenges, read a challenge's student-facing instructions and variable definitions, read the student's own profile, read their own decisions/released results, and read existing student-dashboard classroom context. Identity comes only from authenticated server context; there is no tool argument for choosing a student, organization or classroom.
- Published/start-date visibility uses `Challenge.isVisibleToStudents`. Result release uses the same `canStudentViewResults` helper as the student challenge page. Closing a challenge alone does not release held results.
- Classroom comparisons are limited to the latest released round's averages displayed on the student dashboard, the student's own rank, and participant count. There are no additional cohort filters, peer records, roster searches, or historical class comparisons. Coaching instructions prohibit reconstructing classmates' results from aggregates.
- Tool responses explicitly project fields. Teacher debriefs, grading configuration, instructor notes, hidden outcomes, internal calculation metadata and future challenge definitions are excluded. Tools never call simulation, report-generation, submission, upload or mutation endpoints.
- An open challenge can register an in-memory getter for the current form. **Include my current draft** is unchecked by default; values are read only on an opted-in send. Only current challenge/decision input keys are accepted, with bounded scalar values. This creates a private chat snapshot, never a decision. Consent resets after sending or changing context. Previously shared drafts are labeled unsubmitted and are not assumed to be current.

Only private `StudentChatConversation` and `StudentChatRun` documents are written by this workflow. Prompts, opted-in draft snapshots, generated answers, recovery tool results and execution metadata remain private to the student; teachers have no access to these chat endpoints. Include these collections and provider sessions in the institution's retention/deletion procedures.

## APIs and recovery

All `/v1/ai/student-chat` routes require Clerk authentication, `x-classroom`, active student enrollment and organization membership:

- `GET /`: paginated conversation history (`before` cursor).
- `GET /rounds?page=1`, `GET /rounds/:challengeId`: visible challenge context. Default to the latest open challenge, then a released-result challenge, then the latest visible challenge.
- `POST /messages`: `{prompt, clientMessageId, context: {challengeId?, draft?: {variables, challengeVariableAnswers}}}`; returns `202 {run}`. Reuse the UUID for retries of the same message. One active turn per conversation; conflicting submissions return `409`.
- `GET /runs/:runId` and `/runs/:runId/events`: snapshots/polling or SSE progress.
- `POST /runs/:runId/cancel`: request cancellation; the run stays active until provider termination is confirmed.

Runs continue after panel/browser closure. MongoDB is the durable outbox, and the Bull worker polls due saved OpenAI sessions on startup and every three seconds. Polling drives tool execution, completion, cancellation and recovery without any webhook delivery. Provider errors retry with backoff. Saved tool results are replayed after disconnects without rerunning their reads. Per-run leases and unique execution slots enforce worker safety and global student concurrency.

Each run records its visible-challenge/released-result access snapshot. Background execution checks membership and that snapshot before tools and before acknowledging their results. Visibility changes stop the run. If access narrows, affected historical answers are withheld by the API, and the next message starts a fresh provider session; old provider context is never reused across the restriction. Additional published/released information does not hide earlier conversation history.

The legacy `/v1/ai/chat` and `/chat/history` endpoints now reject students even when the new feature is disabled. Their older model-selected identity tools and unvalidated historical tool results are not reused. Existing legacy records remain stored; there is no automatic history migration.

## Configuration and rollout

Use the existing server-side `OPENAI_API_KEY`. Sessions with background polling are the default execution path; no OpenAI webhook endpoint or signing secret is required to launch. The shared transport uses `environment: {type: "none"}` and only the five student application functions.

| Variable                           | Default                                                          |
| ---------------------------------- | ---------------------------------------------------------------- |
| `OPENAI_WEBHOOK_SECRET`            | Optional; leave unset for polling-only operation                  |
| `STUDENT_ASSISTANT_ENABLED`        | `false`                                                          |
| `STUDENT_ASSISTANT_MODEL`          | `gpt-6-astra`                                                    |
| `STUDENT_ASSISTANT_CONCURRENCY`    | `2` active turns across workers, independent of teacher capacity |
| `STUDENT_ASSISTANT_MAX_SECONDS`    | `1200`                                                           |
| `STUDENT_ASSISTANT_MAX_TOOL_CALLS` | `40`                                                             |

Deploy API, worker and web changes together. Keep workers running (`WORKERS_ENABLED=true`) with MongoDB and Redis/Valkey available. Ensure both student models' indexes exist before enabling the feature; with automatic indexing disabled, run `createIndexes()` for `StudentChatConversation` and `StudentChatRun`. The DigitalOcean app-spec generator propagates the student settings without requiring `OPENAI_WEBHOOK_SECRET`. Keep the flag consistent on the API and workers. Turning it off rejects new access and cancels pending student work while workers stay running to confirm termination.

Before enabling in production, verify Agents API access and smoke test with a staging student account while `OPENAI_WEBHOOK_SECRET` is unset and no OpenAI webhook is registered: open-challenge coaching, opted-in draft sharing with no submission, past-decision analysis, held/released results, two-student isolation, classroom switching, browser closure, worker restart and Stop. Compare domain records before and after. Verify teacher chat still works separately.

Optional webhooks can be enabled later using the [teacher assistant's webhook setup](../teacherChat/README.md#enablement). Signed notifications only advance the next poll. With no signing secret, `POST /v1/webhooks/openai` returns `404` (disabled), without affecting either assistant. Verify signatures and duplicate deliveries only if enabling this optional path; webhook verification is not a launch gate.

## Validation

```sh
node --require ./test/helpers/env.js --test --test-concurrency=1 --test-force-exit services/ai/studentChat/studentChat.integration.test.js services/ai/teacherChat/provider.test.js services/ai/teacherChat/teacherChat.integration.test.js test/helpers/teacherChat.test.js
node --require ./test/helpers/env.js --test --test-force-exit services/webhooks/openai/openai.test.js test/helpers/appSpec.test.js
npm run build:web
```

Integration tests use synthetic records in an isolated MongoDB memory server and a deterministic provider. They cover visibility, explicit field filtering, ownership, read-only guarantees, draft validation, private history, cancellation, duplicate webhooks and interrupted execution. The default fixture has no webhook secret; polling tests exercise the worker sweep through own-record tool calls, completion and later history retrieval without webhook events. Deployment and disabled-endpoint tests cover polling-only configuration. Shared-panel tests cover both audiences and opt-in-only draft access. A live model test, if run, must use synthetic data; deterministic tests do not guarantee coaching quality on every prompt.

Reference: [OpenAI application function tools](https://developers.openai.com/api/docs/guides/agents-api/tools/functions).
