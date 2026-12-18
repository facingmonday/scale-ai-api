const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const express = require("express");
const request = require("supertest");
const { Webhook } = require("svix");
const {
  setupTestDb,
  teardownTestDb,
  clearCollections,
  mongoose,
} = require("../../../test/helpers/db");
const controller = require("./studentChat.controller");
const { createTools, assertStudent, visibleRecords } = require("./tools");
const { executeTick, messageInput } = require("./execution");
const { createProvider, instructions } = require("./provider");
const Run = require("./run.model");
const Conversation = require("./conversation.model");
const Classroom = require("../../classroom/classroom.model");
const Enrollment = require("../../enrollment/enrollment.model");
const Member = require("../../members/member.model");
const Challenge = require("../../challenge/challenge.model");
const Decision = require("../../decision/decision.model");
const Ledger = require("../../ledger/ledger.model");
const Definition = require("../../variableDefinition/variableDefinition.model");
const Variable = require("../../variableDefinition/variableValue.model");
const Metric = require("../../metricDefinition/metricDefinition.model");
const Outcome = require("../../outcome/outcome.model");
const Profile = require("../../profile/profile.model");
const File = require("../../files/files.model");
const oid = () => new mongoose.Types.ObjectId();
const oldFlag = process.env.STUDENT_ASSISTANT_ENABLED;
const oldWebhookSecret = process.env.OPENAI_WEBHOOK_SECRET;
let f;
before(async () => {
  process.env.STUDENT_ASSISTANT_ENABLED = "true";
  delete process.env.OPENAI_WEBHOOK_SECRET;
  await setupTestDb();
  await Conversation.syncIndexes();
  await Run.syncIndexes();
});
after(async () => {
  if (oldFlag === undefined) delete process.env.STUDENT_ASSISTANT_ENABLED;
  else process.env.STUDENT_ASSISTANT_ENABLED = oldFlag;
  if (oldWebhookSecret === undefined) delete process.env.OPENAI_WEBHOOK_SECRET;
  else process.env.OPENAI_WEBHOOK_SECRET = oldWebhookSecret;
  await teardownTestDb();
});
beforeEach(async () => {
  await clearCollections();
  controller.enqueue = async () => {};
  const scope = { organization: oid(), classroomId: oid(), userId: oid() };
  const peer = oid(),
    teacher = oid(),
    foreign = { organization: oid(), classroomId: oid(), userId: oid() };
  const rounds = {
    open: oid(),
    completed: oid(),
    held: oid(),
    draft: oid(),
    scheduled: oid(),
    foreign: oid(),
  };
  const filter = {
    organization: scope.organization,
    classroomId: scope.classroomId,
  };
  await Classroom.collection.insertMany([
    {
      _id: scope.classroomId,
      organization: scope.organization,
      name: "Public class",
      description: "Student instructions",
      isActive: true,
    },
    { _id: foreign.classroomId, organization: foreign.organization },
  ]);
  await Member.collection.insertMany(
    [scope.userId, peer, teacher, foreign.userId].map((userId) => ({
      _id: userId,
      clerkUserId: String(userId),
      firstName: userId === peer ? "PRIVATE_PEER_NAME" : "Student",
      organizationMemberships: [
        {
          organizationId:
            userId === foreign.userId
              ? foreign.organization
              : scope.organization,
          role: userId === teacher ? "org:admin" : "org:member",
        },
      ],
    })),
  );
  await Enrollment.collection.insertMany([
    { ...scope, role: "member", isRemoved: false },
    { ...scope, userId: peer, role: "member", isRemoved: false },
    { ...scope, userId: teacher, role: "admin", isRemoved: false },
    { ...foreign, role: "member", isRemoved: false },
  ]);
  await Challenge.collection.insertMany(
    Object.entries(rounds).map(([name, _id], i) => ({
      _id,
      ...(name === "foreign"
        ? {
            organization: foreign.organization,
            classroomId: foreign.classroomId,
          }
        : filter),
      title: name,
      week: i + 1,
      description: "Choose carefully",
      isPublished: name !== "draft",
      isClosed: ["completed", "held"].includes(name),
      publishAt:
        name === "scheduled" ? new Date(Date.now() + 86400000) : new Date(0),
      feedbackReleaseMode: "MANUAL",
      isFeedbackReleased: name === "completed",
      grading: { answer: "SECRET_RUBRIC" },
      debrief: { content: "TEACHER_DEBRIEF" },
    })),
  );
  await Definition.collection.insertMany([
    {
      ...filter,
      key: "quantity",
      label: "Quantity",
      description: "Units to prepare",
      appliesTo: "decision",
      dataType: "number",
      min: 0,
      max: 1000,
      isActive: true,
      challengeId: null,
    },
    {
      ...filter,
      key: "reason",
      label: "Reason",
      appliesTo: "challenge",
      challengeId: rounds.open,
      dataType: "select",
      options: [
        {
          label: "Balance risk",
          value: "balance",
          correctAnswer: "SECRET_OPTION",
        },
      ],
      isActive: true,
    },
    {
      ...filter,
      key: "future",
      label: "SECRET_FUTURE_QUESTION",
      appliesTo: "challenge",
      challengeId: rounds.draft,
      dataType: "string",
      isActive: true,
    },
  ]);
  await Metric.collection.insertOne({
    ...filter,
    key: "waste",
    label: "Waste units",
    dataType: "number",
    format: "number",
    isActive: true,
    isPrimaryLeaderboardMetric: true,
    leaderboardSortDirection: "asc",
    aggregation: "sum",
    displayIn: { leaderboard: true, studentLeaderboard: true },
  });
  for (const name of ["completed", "held"]) {
    const decisionId = oid();
    await Decision.collection.insertOne({
      _id: decisionId,
      ...scope,
      challengeId: rounds[name],
      submittedAt: new Date(),
      processingStatus: "completed",
    });
    await Variable.collection.insertOne({
      ...filter,
      appliesTo: "decision",
      ownerId: decisionId,
      variableKey: "quantity",
      value: 12,
    });
    await Ledger.collection.insertOne({
      ...scope,
      decisionId,
      challengeId: rounds[name],
      metrics: { waste: name === "held" ? 999 : 3 },
      summary: name === "held" ? "UNRELEASED_RESULT" : "Own released summary",
      aiMetadata: { secret: "SECRET_METADATA" },
      calculationContext: {
        decisionVariables: { quantity: 12, internalSecret: "SECRET_FORMULA" },
        hiddenNotes: "SECRET_FORMULA",
      },
      createdDate: new Date(),
    });
    await Outcome.collection.insertOne({
      ...filter,
      challengeId: rounds[name],
      notes: name === "held" ? "UNRELEASED_OUTCOME" : "Public outcome",
      hiddenNotes: "SECRET_OUTCOME",
    });
  }
  await Ledger.collection.insertOne({
    ...scope,
    userId: peer,
    challengeId: rounds.completed,
    metrics: { waste: 5 },
    summary: "PRIVATE_PEER_RESULT",
  });
  await Decision.collection.insertOne({
    ...scope,
    userId: peer,
    challengeId: rounds.completed,
    challengeVariableAnswers: { private: "PRIVATE_PEER_DECISION" },
    processingStatus: "completed",
  });
  await Profile.collection.insertMany([
    { ...scope, shopName: "Own shop" },
    { ...scope, userId: peer, shopName: "PRIVATE_PEER_SHOP" },
  ]);
  await File.collection.insertOne({ ...filter, name: "PRIVATE_VAULT_CONTENT" });
  f = { scope, peer, teacher, foreign, rounds, filter };
});
function appAs(scope = f.scope, role = "member") {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { _id: scope.userId };
    req.organization = { _id: scope.organization };
    req.activeClassroom = {
      _id: scope.classroomId,
      organization: scope.organization,
    };
    req.classroomRole = role;
    req.clerkUser = { id: "student-clerk" };
    next();
  });
  app.use(controller.authorize);
  app.get("/", controller.history);
  app.get("/rounds", controller.rounds);
  app.get("/rounds/:challengeId", controller.round);
  app.post("/messages", controller.submit);
  app.get("/runs/:runId", controller.run);
  app.post("/runs/:runId/cancel", controller.cancel);
  app.get("/runs/:runId/events", controller.events);
  return app;
}
const payload = (extra = {}) => ({
  prompt: "Help me understand my choices",
  clientMessageId: randomUUID(),
  context: { challengeId: String(f.rounds.open) },
  ...extra,
});
async function submit(extra = {}) {
  return (
    await request(appAs()).post("/messages").send(payload(extra)).expect(202)
  ).body.run;
}
function provider() {
  const state = {
    created: 0,
    sent: 0,
    cancelled: 0,
    results: [],
    status: "in_progress",
    actions: [],
  };
  return {
    state,
    create: async (_run, definitions, input) => {
      state.created++;
      state.definitions = definitions;
      state.input = input;
      return { id: "student-session" };
    },
    findCreated: async () => ({ id: "student-session" }),
    retrieve: async () => ({
      id: "student-session",
      status: "in_progress",
      required_actions: state.actions,
    }),
    turns: async () => [{ id: "student-turn", status: state.status }],
    items: async () => [
      {
        type: "message",
        role: "assistant",
        phase: "final_answer",
        content: [
          {
            type: "output_text",
            text: "Consider waste and capacity. What tradeoff matters to you?",
          },
        ],
      },
    ],
    send: async () => {
      state.sent++;
    },
    cancel: async () => {
      state.cancelled++;
    },
    toolResult: async (_session, _action, result) => {
      state.results.push(result);
    },
  };
}

test("student tools expose only published, started challenges and safe variable definitions", async () => {
  const tools = createTools(f.scope);
  const rounds = await tools.execute("list_rounds", {});
  assert.deepEqual(
    new Set(rounds.data.map((r) => r.title)),
    new Set(["open", "completed", "held"]),
  );
  assert.equal(rounds.defaultRoundId, String(f.rounds.open));
  assert.equal(rounds.data.find((r) => r.title === "held").resultCount, 0);
  const result = await tools.execute("get_round", {
    challengeId: String(f.rounds.open),
  });
  assert.equal(
    result.round.variableDefinitions.find((v) => v.key === "quantity").max,
    1000,
  );
  assert.doesNotMatch(JSON.stringify(result), /SECRET_|TEACHER_DEBRIEF/);
  for (const name of ["draft", "scheduled", "foreign"])
    await assert.rejects(
      tools.execute("get_round", { challengeId: String(f.rounds[name]) }),
      /not found/,
    );
});

test("own saved decisions and released results exclude peer records and hidden calculation context", async () => {
  const result = await createTools(f.scope).execute("get_my_decisions", {});
  assert.equal(result.total, 3);
  const released = result.data.find((r) => r.title === "completed");
  assert.equal(released.decision.variables.quantity, 12);
  assert.equal(released.result.metrics.waste, 3);
  assert.equal(
    released.result.resultExplanation.details.publicOutcome.notes,
    "Public outcome",
  );
  assert.equal(result.data.find((r) => r.title === "held").result, null);
  assert.equal(result.data.find((r) => r.title === "open").decision, null);
  assert.doesNotMatch(
    JSON.stringify(result),
    /SECRET_|PRIVATE_PEER|UNRELEASED_/,
  );
});

test("closed and incomplete challenges obey the same feedback-release rule as the student page", async () => {
  await Challenge.collection.updateOne(
    { _id: f.rounds.completed },
    { $set: { isFeedbackReleased: false } },
  );
  const tools = createTools(f.scope);
  assert.equal(
    (
      await tools.execute("get_my_decisions", {
        challengeId: String(f.rounds.completed),
      })
    ).data[0].result,
    null,
  );
  await Challenge.collection.updateOne(
    { _id: f.rounds.completed },
    { $set: { feedbackReleaseMode: "IMMEDIATE" } },
  );
  assert.ok(
    (
      await tools.execute("get_my_decisions", {
        challengeId: String(f.rounds.completed),
      })
    ).data[0].result,
  );
  await Decision.collection.updateOne(
    { ...f.scope, challengeId: f.rounds.completed },
    { $set: { processingStatus: "processing" } },
  );
  assert.equal(
    (
      await tools.execute("get_my_decisions", {
        challengeId: String(f.rounds.completed),
      })
    ).data[0].result,
    null,
  );
});

test("classroom context matches the existing student dashboard and never returns classmates", async () => {
  const dashboard = await Classroom.getStudentDashboard(
    f.scope.classroomId,
    f.scope.organization,
    f.scope.userId,
  );
  assert.ok(dashboard.leaderboards[0].entries.some((entry) => entry.profileName === "PRIVATE_PEER_SHOP"));
  const result = await createTools(f.scope).execute(
    "get_classroom_context",
    {},
  );
  assert.equal(
    result.classStatistics.averages.waste,
    dashboard.classStatistics.averages.waste,
  );
  assert.equal(result.classStatistics.rank, 1);
  assert.equal(result.classStatistics.participantCount, 2);
  assert.doesNotMatch(
    JSON.stringify(result),
    /PRIVATE_|SECRET_|UNRELEASED_|userId|clerkUserId/,
  );
});

test("tools reject identity overrides, arbitrary operations and teacher tools", async () => {
  const tools = createTools(f.scope);
  assert.equal(tools.definitions.length, 5);
  for (const name of [
    "get_my_decisions",
    "get_my_profile",
    "get_classroom_context",
  ]) {
    await assert.rejects(tools.execute(name, { studentId: String(f.peer) }));
    await assert.rejects(
      tools.execute(name, { classroomId: String(f.foreign.classroomId) }),
    );
  }
  for (const name of [
    "search_students",
    "compare_students",
    "get_round_summary",
    "run_simulation",
    "constructor",
    "update_decision",
  ])
    await assert.rejects(tools.execute(name, {}), /not permitted/);
});

test("all tools and chat execution leave classroom records and vault unchanged", async () => {
  const models = [
    Classroom,
    Member,
    Enrollment,
    Challenge,
    Decision,
    Ledger,
    Profile,
    Outcome,
    Definition,
    Variable,
    Metric,
    File,
  ];
  const snapshot = async () =>
    JSON.stringify(
      await Promise.all(
        models.map((m) => m.collection.find({}).sort({ _id: 1 }).toArray()),
      ),
    );
  const before = await snapshot();
  const tools = createTools(f.scope);
  for (const [name, args] of [
    ["list_rounds", {}],
    ["get_round", { challengeId: String(f.rounds.open) }],
    ["get_my_profile", {}],
    ["get_my_decisions", {}],
    ["get_classroom_context", {}],
  ])
    await tools.execute(name, args);
  const run = await submit();
  const fake = provider();
  fake.state.actions = [
    {
      type: "function_call",
      name: "get_my_decisions",
      turn_id: "student-turn",
      call_id: "call",
      arguments: {},
    },
  ];
  await executeTick(run.id, { provider: fake });
  fake.state.status = "completed";
  await executeTick(run.id, { provider: fake });
  assert.equal(await snapshot(), before);
});

test("drafts are opt-in chat snapshots with challenge-specific allowlisted keys", async () => {
  const draft = {
    variables: { quantity: 42 },
    challengeVariableAnswers: { reason: "balance" },
  };
  const run = await submit({
    context: { challengeId: String(f.rounds.open), draft },
  });
  assert.deepEqual(run.context.draft, draft);
  assert.match(messageInput(await Run.findById(run.id)), /UNSUBMITTED/);
  const tools = createTools(f.scope);
  await assert.rejects(
    tools.validateContext({
      challengeId: String(f.rounds.open),
      draft: { ...draft, variables: { hidden: 1 } },
    }),
    /not available/,
  );
  await assert.rejects(
    tools.validateContext({ challengeId: String(f.rounds.completed), draft }),
    /open challenge/,
  );
  await assert.rejects(tools.validateContext({ draft }), /open challenge/);
  await request(appAs())
    .post("/messages")
    .send(payload({ context: { studentId: String(f.peer) } }))
    .expect(400);
});

test("private history, progress and cancellation enforce owner, classroom, organization and role", async () => {
  const run = await submit();
  const peer = appAs({ ...f.scope, userId: f.peer });
  assert.equal((await request(peer).get("/").expect(200)).body.runs.length, 0);
  for (const app of [peer, appAs(f.foreign)]) {
    await request(app).get(`/runs/${run.id}`).expect(404);
    await request(app).post(`/runs/${run.id}/cancel`).expect(404);
  }
  await request(appAs({ ...f.scope, userId: f.teacher }, "admin"))
    .get("/")
    .expect(403);
  await request(appAs({ ...f.scope, classroomId: f.foreign.classroomId }))
    .get("/")
    .expect(403);
  await request(appAs({ ...f.scope, organization: f.foreign.organization }))
    .get("/")
    .expect(403);
});

test("duplicate submissions share one run and reconnect restores the completed answer", async () => {
  const data = payload();
  const responses = await Promise.all([
    request(appAs()).post("/messages").send(data),
    request(appAs()).post("/messages").send(data),
  ]);
  assert.deepEqual(
    responses.map((r) => r.status),
    [202, 202],
  );
  assert.equal(responses[0].body.run.id, responses[1].body.run.id);
  await request(appAs()).post("/messages").send(payload()).expect(409);
  const fake = provider();
  const id = responses[0].body.run.id;
  await executeTick(id, { provider: fake });
  assert.equal((await request(appAs()).get("/")).body.runs[0].active, true);
  fake.state.status = "completed";
  await executeTick(id, { provider: fake });
  assert.match(
    (await request(appAs()).get("/")).body.runs[0].output,
    /tradeoff/,
  );
});

test("background polling executes own-record tools and restores an answer without webhooks", async () => {
  assert.equal(process.env.OPENAI_WEBHOOK_SECRET, undefined);
  const {
    recoverStudentChats,
  } = require("../../../lib/queues/student-chat-worker");
  const run = await submit();
  const fake = provider();
  fake.state.actions = [
    {
      type: "function_call",
      turn_id: "student-turn",
      call_id: "poll-call",
      name: "get_my_decisions",
      arguments: {},
    },
  ];
  let ticks = 0;
  const poll = () =>
    recoverStudentChats(async (runId) => {
      assert.equal(String(runId), run.id);
      ticks++;
      await executeTick(runId, { provider: fake });
    });
  await poll();
  assert.equal(fake.state.results.length, 1);
  assert.equal(fake.state.results[0].success, true);
  assert.doesNotMatch(
    JSON.stringify(fake.state.results),
    /PRIVATE_PEER|UNRELEASED_/,
  );
  assert.ok((await Run.findById(run.id)).nextCheckAt > new Date());
  await poll();
  assert.equal(ticks, 1);
  fake.state.actions = [];
  fake.state.status = "completed";
  await Run.updateOne({ _id: run.id }, { $set: { nextCheckAt: new Date(0) } });
  await poll();
  const saved = await Run.findById(run.id);
  assert.equal(saved.active, false);
  assert.equal(saved.status, "completed");
  await poll();
  assert.equal(ticks, 2);
  assert.equal(fake.state.created, 1);
  const refreshed = await request(appAs()).get("/").expect(200);
  assert.match(refreshed.body.runs[0].output, /tradeoff/);
});

test("revoked enrollment stops background work before any tool result is delivered", async () => {
  const run = await submit();
  const fake = provider();
  await executeTick(run.id, { provider: fake });
  await Enrollment.collection.updateOne(
    { ...f.scope },
    { $set: { isRemoved: true } },
  );
  fake.state.actions = [
    {
      type: "function_call",
      name: "get_my_profile",
      turn_id: "student-turn",
      call_id: "call",
      arguments: {},
    },
  ];
  await executeTick(run.id, { provider: fake });
  assert.equal(fake.state.cancelled, 1);
  assert.equal(fake.state.results.length, 0);
  await request(appAs()).get("/").expect(403);
  await assert.rejects(assertStudent(f.scope));
});

test("withdrawn feedback hides old answers and starts a clean provider session on follow-up", async () => {
  const run = await submit();
  const fake = provider();
  await executeTick(run.id, { provider: fake });
  fake.state.status = "completed";
  await executeTick(run.id, { provider: fake });
  await Challenge.collection.updateOne(
    { _id: f.rounds.completed },
    { $set: { isFeedbackReleased: false } },
  );
  const history = (await request(appAs()).get("/").expect(200)).body.runs;
  assert.equal(history[0].output, "");
  assert.equal(history[0].prompt, "Earlier message");
  const next = await submit();
  const fresh = provider();
  await executeTick(next.id, { provider: fresh });
  assert.equal(fresh.state.created, 1);
  assert.equal(fresh.state.sent, 0);
});

test("visibility changes during a tool read prevent its saved result being sent", async () => {
  const run = await submit();
  const fake = provider();
  fake.state.actions = [
    {
      type: "function_call",
      name: "get_my_decisions",
      turn_id: "student-turn",
      call_id: "call",
      arguments: {},
    },
  ];
  const real = createTools(f.scope);
  const tools = {
    definitions: real.definitions,
    execute: async (...args) => {
      const result = await real.execute(...args);
      await Challenge.collection.updateOne(
        { _id: f.rounds.completed },
        { $set: { isFeedbackReleased: false } },
      );
      return result;
    },
  };
  await executeTick(run.id, { provider: fake, tools });
  assert.equal(fake.state.results.length, 0);
  assert.equal((await Run.findById(run.id)).toolResults.length, 0);
  await executeTick(run.id, { provider: fake });
  assert.equal(fake.state.cancelled, 1);
});

test("cancellation waits for provider confirmation and follow-up is then allowed", async () => {
  const run = await submit();
  const fake = provider();
  await executeTick(run.id, { provider: fake });
  await request(appAs()).post(`/runs/${run.id}/cancel`).expect(200);
  await executeTick(run.id, { provider: fake });
  assert.equal(fake.state.cancelled, 1);
  assert.equal((await Run.findById(run.id)).active, true);
  fake.state.status = "cancelled";
  await executeTick(run.id, { provider: fake });
  assert.equal((await Run.findById(run.id)).active, false);
  await submit();
});

test("worker recovery replays saved tool results without executing the tool twice", async () => {
  const run = await submit();
  const fake = provider();
  let executions = 0;
  const real = createTools(f.scope);
  fake.state.actions = [
    {
      type: "function_call",
      name: "get_round",
      turn_id: "student-turn",
      call_id: "call",
      arguments: { challengeId: String(f.rounds.open) },
    },
  ];
  const tools = {
    definitions: real.definitions,
    execute: async (...args) => {
      executions++;
      return real.execute(...args);
    },
  };
  const deliver = fake.toolResult;
  let failed = false;
  fake.toolResult = async (...args) => {
    if (!failed) {
      failed = true;
      throw new Error("Connection lost");
    }
    return deliver(...args);
  };
  await executeTick(run.id, { provider: fake, tools });
  await executeTick(run.id, { provider: fake, tools });
  assert.equal(executions, 1);
  assert.equal(fake.state.results.length, 1);
});

test("empty classes and paginated histories expose no extra classmates or hidden rounds", async () => {
  await Ledger.collection.deleteMany({});
  const tools = createTools(f.scope);
  assert.equal(
    (await tools.execute("get_classroom_context", {})).classStatistics,
    null,
  );
  const all = [];
  for (let page = 1; page <= 3; page++)
    all.push(
      ...(await tools.execute("get_my_decisions", { page, limit: 1 })).data,
    );
  assert.equal(new Set(all.map((r) => r.roundId)).size, 3);
  assert.ok(all.every((r) => r.result === null));
});

test("student provider has the isolated identity and coaching contract", async () => {
  let sent;
  const api = createProvider({
    post: async (url, options) => {
      sent = { url, options };
      return { id: "s" };
    },
  });
  const tools = createTools(f.scope);
  await api.create(
    { _id: "run", model: "test" },
    tools.definitions,
    "Synthetic only",
  );
  assert.deepEqual(sent.options.body.environment, { type: "none" });
  assert.equal(sent.options.body.metadata.scale_student_run_id, "run");
  assert.deepEqual(sent.options.body.agent.tools, tools.definitions);
  assert.match(instructions, /Do not choose or prescribe final values/);
  assert.match(instructions, /unsubmitted snapshot/);
});

test("legacy student chat and legacy history cannot bypass scoped tools", async () => {
  const legacy = require("../ai.controller");
  for (const handler of [legacy.chat, legacy.getChatHistory]) {
    let status;
    const res = {
      status(code) {
        status = code;
        return this;
      },
      json() {},
    };
    await handler({ classroomRole: "member" }, res);
    assert.equal(status, 403);
  }
});

test("signed duplicate webhooks wake student runs without creating messages", async () => {
  const run = await submit();
  await Run.updateOne(
    { _id: run.id },
    {
      $set: {
        sessionId: "student-session",
        nextCheckAt: new Date(Date.now() + 60000),
      },
    },
  );
  const secret =
    "whsec_" +
    Buffer.from("synthetic-signature-secret-32bytes").toString("base64");
  const previous = process.env.OPENAI_WEBHOOK_SECRET;
  process.env.OPENAI_WEBHOOK_SECRET = secret;
  try {
    const app = express();
    app.use("/", require("../../webhooks/openai"));
    const body = JSON.stringify({
      type: "agent.session.idle",
      data: { id: "student-session" },
    });
    const time = new Date();
    const signature = new Webhook(secret).sign("event-student", time, body);
    for (let i = 0; i < 2; i++)
      await request(app)
        .post("/")
        .set("Content-Type", "application/json")
        .set("webhook-id", "event-student")
        .set("webhook-timestamp", String(Math.floor(time.getTime() / 1000)))
        .set("webhook-signature", signature)
        .send(body)
        .expect(200);
    assert.equal(await Run.countDocuments({}), 1);
    const saved = await Run.findById(run.id);
    assert.equal(saved.active, true);
    assert.ok(saved.nextCheckAt <= new Date());
  } finally {
    if (previous === undefined) delete process.env.OPENAI_WEBHOOK_SECRET;
    else process.env.OPENAI_WEBHOOK_SECRET = previous;
  }
});

test("class comparisons include only the four metrics displayed in the student dashboard", async () => {
  await Metric.collection.insertMany(
    Array.from({ length: 6 }, (_, i) => ({
      ...f.filter,
      key: `m${i}`,
      label: `Metric ${i}`,
      dataType: "number",
      isActive: true,
      sortOrder: i,
      displayIn: { kpi: true },
      leaderboardSortDirection: "desc",
    })),
  );
  await Ledger.collection.updateMany(
    { challengeId: f.rounds.completed },
    {
      $set: Object.fromEntries(
        Array.from({ length: 6 }, (_, i) => [`metrics.m${i}`, i + 1]),
      ),
    },
  );
  const result = await createTools(f.scope).execute(
    "get_classroom_context",
    {},
  );
  assert.deepEqual(Object.keys(result.classStatistics.averages), [
    "m0",
    "m1",
    "m2",
    "m3",
  ]);
  assert.equal(result.classStatistics.averages.m4, undefined);
  assert.equal(result.classStatistics.averages.waste, undefined);
});

test("the student feature flag denies access and cancels existing work independently of teacher chat", async () => {
  const run = await submit();
  const fake = provider();
  await executeTick(run.id, { provider: fake });
  process.env.STUDENT_ASSISTANT_ENABLED = "false";
  try {
    await request(appAs()).get("/").expect(404);
    await executeTick(run.id, { provider: fake });
    assert.equal(fake.state.cancelled, 1);
  } finally {
    process.env.STUDENT_ASSISTANT_ENABLED = "true";
  }
});
