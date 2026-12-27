const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Webhook } = require("svix");
const express = require("express");
const request = require("supertest");
const {
  setupTestDb,
  teardownTestDb,
  clearCollections,
  mongoose,
} = require("../../../test/helpers/db");
const { createTools, assertTeacher } = require("./tools");
const Run = require("./run.model");
const Conversation = require("./conversation.model");
const controller = require("./teacherChat.controller");
const { executeTick } = require("./execution");
const Classroom = require("../../classroom/classroom.model");
const Enrollment = require("../../enrollment/enrollment.model");
const Member = require("../../members/member.model");
const Challenge = require("../../challenge/challenge.model");
const Decision = require("../../decision/decision.model");
const Ledger = require("../../ledger/ledger.model");
const Metric = require("../../metricDefinition/metricDefinition.model");
const Job = require("../../job/job.model");
const Profile = require("../../profile/profile.model");
const Variable = require("../../variableDefinition/variableValue.model");
const Definition = require("../../variableDefinition/variableDefinition.model");
const File = require("../../files/files.model");
const oid = () => new mongoose.Types.ObjectId();
const oldFlag = process.env.TEACHER_ASSISTANT_ENABLED;
const oldWebhookSecret = process.env.OPENAI_WEBHOOK_SECRET;
let fixture;
before(async () => {
  process.env.TEACHER_ASSISTANT_ENABLED = "true";
  delete process.env.OPENAI_WEBHOOK_SECRET;
  await setupTestDb();
  await Conversation.syncIndexes();
  await Run.syncIndexes();
  controller.enqueue = async () => {};
});
after(async () => {
  if (oldFlag === undefined) delete process.env.TEACHER_ASSISTANT_ENABLED;
  else process.env.TEACHER_ASSISTANT_ENABLED = oldFlag;
  if (oldWebhookSecret === undefined) delete process.env.OPENAI_WEBHOOK_SECRET;
  else process.env.OPENAI_WEBHOOK_SECRET = oldWebhookSecret;
  await teardownTestDb();
});
beforeEach(async () => {
  controller.enqueue = async () => {};
  await clearCollections();
  fixture = await seed();
});

async function seed() {
  const scope = { organization: oid(), classroomId: oid(), userId: oid() };
  const otherTeacher = oid();
  const foreignClass = oid();
  const foreignOrg = oid();
  const foreignStudent = oid();
  const roundId = oid();
  const students = [oid(), oid(), oid()];
  await Classroom.collection.insertMany([
    {
      _id: scope.classroomId,
      organization: scope.organization,
      name: "Test class",
    },
    { _id: foreignClass, organization: foreignOrg },
  ]);
  await Member.collection.insertMany(
    [
      {
        _id: scope.userId,
        firstName: "Teacher",
        organizationMemberships: [
          { organizationId: scope.organization, role: "org:member",teacher:true },
        ],
      },
      {
        _id: otherTeacher,
        firstName: "Colleague",
        organizationMemberships: [
          { organizationId: scope.organization, role: "org:member",teacher:true },
        ],
      },
      ...students.map((_id, i) => ({
        _id,
        firstName: i < 2 ? "Alex" : "Sam",
        lastName: i < 2 ? "Lee" : "Missing",
        organizationMemberships: [
          { organizationId: scope.organization, role: "org:member" },
        ],
      })),
      {
        _id: foreignStudent,
        firstName: "Foreign",
        organizationMemberships: [
          { organizationId: foreignOrg, role: "org:member" },
        ],
      },
    ].map((member) => ({ ...member, clerkUserId: `clerk-${member._id}` })),
  );
  await Enrollment.collection.insertMany([
    ...[scope.userId, otherTeacher].map((userId) => ({
      ...scope,
      userId,
      role: "admin",
      isRemoved: false,
    })),
    ...students.map((userId, i) => ({
      ...scope,
      userId,
      role: "member",
      isRemoved: false,
      studentId: `S${i}`,
    })),
    {
      organization: foreignOrg,
      classroomId: foreignClass,
      userId: foreignStudent,
      role: "member",
      isRemoved: false,
    },
  ]);
  await Challenge.collection.insertMany([
    {
      _id: roundId,
      organization: scope.organization,
      classroomId: scope.classroomId,
      title: "Round 2",
      week: 2,
      isClosed: true,
    },
    {
      _id: oid(),
      organization: foreignOrg,
      classroomId: foreignClass,
      title: "Foreign round",
      week: 99,
    },
  ]);
  await Metric.collection.insertOne({
    organization: scope.organization,
    classroomId: scope.classroomId,
    key: "waste",
    label: "Waste units",
    dataType: "number",
    isActive: true,
    leaderboardSortDirection: "asc",
    isPrimaryLeaderboardMetric: true,
    displayIn: { leaderboard: true },
  });
  await Definition.collection.insertOne({
    organization: scope.organization,
    classroomId: scope.classroomId,
    key: "ordered",
    label: "Units ordered",
    dataType: "number",
    appliesTo: "decision",
    isActive: true,
  });
  for (let i = 0; i < 2; i++) {
    const decisionId = oid();
    const profileId = oid();
    const base = {
      organization: scope.organization,
      classroomId: scope.classroomId,
      userId: students[i],
      challengeId: roundId,
    };
    await Decision.collection.insertOne({
      _id: decisionId,
      ...base,
      submittedAt: new Date(),
      processingStatus: "completed",
    });
    await Variable.collection.insertOne({
      ...base,
      appliesTo: "decision",
      ownerId: decisionId,
      variableKey: "ordered",
      value: 100 + i * 100,
    });
    await Ledger.collection.insertOne({
      ...base,
      decisionId,
      profileId,
      metrics: { waste: i ? 30 : 10 },
      calculationContext: { decisionVariables: { ordered: 100 + i * 100 } },
      summary: "Recorded result",
    });
    await Job.collection.insertOne({
      ...base,
      decisionId,
      status: "completed",
      dryRun: false,
    });
    await Profile.collection.insertOne({
      _id: profileId,
      ...base,
      shopName: `Shop ${i}`,
    });
  }
  return {
    scope,
    otherTeacher,
    foreignClass,
    foreignOrg,
    foreignStudent,
    roundId,
    students,
  };
}
function appAs(
  userId = fixture.scope.userId,
  classroomId = fixture.scope.classroomId,
  organization = fixture.scope.organization,
  role = "admin",
) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { _id: userId };
    req.organization = { _id: organization };
    req.activeClassroom = { _id: classroomId, organization };
    req.classroomRole = role;
    req.clerkUser = { id: "teacher-clerk" };
    next();
  });
  app.use(controller.authorize);
  app.get("/", controller.history);
  app.post("/messages", controller.submit);
  app.get("/runs/:runId", controller.run);
  app.post("/runs/:runId/cancel", controller.cancel);
  return app;
}
function payload(prompt = "Analyze this round") {
  return {
    prompt,
    clientMessageId: randomUUID(),
    context: { challengeId: String(fixture.roundId) },
  };
}
async function newRun(scope = fixture.scope) {
  const conversation = await Conversation.create({
    ...scope,
    createdBy: "teacher",
    updatedBy: "teacher",
  });
  const run = await Run.create({
    ...scope,
    conversationId: conversation._id,
    clientMessageId: randomUUID(),
    prompt: "Analyze",
    context: { challengeId: String(fixture.roundId) },
    createdBy: "teacher",
    updatedBy: "teacher",
  });
  return run;
}
function fakeProvider() {
  const state = {
    created: 0,
    sent: 0,
    cancelled: 0,
    calls: 0,
    session: { id: "sess1", status: "in_progress", required_actions: [] },
    turns: [{ id: "turn1", status: "in_progress" }],
    output: "Evidence-backed debrief",
  };
  return {
    state,
    create: async () => {
      state.created++;
      return state.session;
    },
    findCreated: async () => state.session,
    retrieve: async () => state.session,
    turns: async () => state.turns,
    items: async () => [
      {
        type: "message",
        role: "assistant",
        phase: "final_answer",
        content: [{ type: "output_text", text: state.output }],
      },
    ],
    send: async () => {
      state.sent++;
    },
    cancel: async () => {
      state.cancelled++;
    },
    toolResult: async () => {
      state.calls++;
    },
  };
}

test("round summaries and comparisons use custom metric direction and include missing submissions", async () => {
  const tools = createTools(fixture.scope);
  const summary = await tools.execute("get_round_summary", {
    challengeId: String(fixture.roundId),
  });
  assert.equal(summary.overallMetrics.waste.average, 20);
  assert.equal(summary.metricDefinitions[0].better, "lower");
  assert.equal(summary.enrolledStudents, 3);
  assert.equal(summary.submittedStudents, 2);
  const comparison = await tools.execute("compare_students", {
    challengeId: String(fixture.roundId),
    order: "weaker",
  });
  assert.equal(comparison.data[0].metricValue, 30);
  assert.equal(comparison.data[2].submitted, false);
  const stronger = await tools.execute("compare_students", {
    challengeId: String(fixture.roundId),
    order: "stronger",
    limit: 1,
  });
  assert.equal(stronger.data[0].metricValue, 10);
  assert.equal(stronger.hasMore, true);
  assert.equal(stronger.total, 3);
});

test("duplicate student names remain separate and student variables/results are scoped", async () => {
  const tools = createTools(fixture.scope);
  const results = await tools.execute("search_students", { query: "Alex Lee" });
  assert.equal(results.total, 2);
  const student = await tools.execute("get_student_results", {
    studentId: String(fixture.students[0]),
    challengeId: String(fixture.roundId),
  });
  assert.equal(student.data[0].decisionVariables[0].value, 100);
  assert.equal(student.data[0].result.metrics.waste, 10);
  assert.equal(student.student.name, "Alex Lee");
  await assert.rejects(
    tools.execute("get_student_results", {
      studentId: String(fixture.foreignStudent),
    }),
    /not found/,
  );
  await assert.rejects(
    tools.execute("get_round", { challengeId: String(oid()) }),
    /not found/,
  );
  await assert.rejects(
    tools.execute("get_round", {
      challengeId: String(fixture.roundId),
      classroomId: String(fixture.foreignClass),
    }),
  );
  await assert.rejects(tools.execute("update_challenge", {}), /not permitted/);
});

test("every analysis tool leaves domain collections unchanged", async () => {
  const models = [
    Classroom,
    Enrollment,
    Member,
    Challenge,
    Decision,
    Ledger,
    Metric,
    Job,
    Profile,
    Variable,
    Definition,
    File,
  ];
  async function snapshot() {
    return Promise.all(
      models.map(async (model) =>
        JSON.stringify(
          await model.collection.find({}).sort({ _id: 1 }).toArray(),
        ),
      ),
    );
  }
  const before = await snapshot();
  const tools = createTools(fixture.scope);
  await tools.execute("list_rounds", {});
  await tools.execute("get_round", { challengeId: String(fixture.roundId) });
  await tools.execute("search_students", {});
  await tools.execute("get_round_summary", {
    challengeId: String(fixture.roundId),
  });
  await tools.execute("get_student_results", {
    studentId: String(fixture.students[0]),
  });
  await tools.execute("compare_students", {
    challengeId: String(fixture.roundId),
  });
  assert.deepEqual(await snapshot(), before);
});

test("empty and incomplete rounds are labeled and no summaries are invented", async () => {
  await Ledger.collection.deleteMany({});
  const tools = createTools(fixture.scope);
  const summary = await tools.execute("get_round_summary", {
    challengeId: String(fixture.roundId),
  });
  assert.equal(summary.totalResults, 0);
  assert.deepEqual(summary.overallMetrics, {});
  assert.equal(summary.readiness.ready, false);
  const list = await tools.execute("list_rounds", {});
  assert.equal(list.defaultRoundId, null);
});

test("teacher-only access rejects students and foreign classrooms and hides other teachers' conversations", async () => {
  const app = appAs();
  const response = await request(app)
    .post("/messages")
    .send(payload())
    .expect(202);
  const runId = response.body.run.id;
  await request(appAs(fixture.students[0], undefined, undefined, "member"))
    .get("/")
    .expect(403);
  await request(appAs(fixture.scope.userId, fixture.foreignClass))
    .get("/")
    .expect(403);
  await request(appAs(fixture.otherTeacher)).get(`/runs/${runId}`).expect(404);
  const history = await request(appAs(fixture.otherTeacher))
    .get("/")
    .expect(200);
  assert.deepEqual(history.body.runs, []);
  await request(appAs(fixture.otherTeacher))
    .post(`/runs/${runId}/cancel`)
    .expect(404);
});

test("concurrent submission is atomic and repeated message IDs are idempotent", async () => {
  const app = appAs();
  const message = payload();
  const results = await Promise.all([
    request(app).post("/messages").send(message),
    request(app).post("/messages").send(message),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    [202, 202],
  );
  assert.equal(results[0].body.run.id, results[1].body.run.id);
  await request(app)
    .post("/messages")
    .send(payload("Another task"))
    .expect(409);
  await request(app)
    .post("/messages")
    .send({ ...message, prompt: "Changed" })
    .expect(409);
  assert.equal(await Run.countDocuments({}), 1);
});

test("browser reconnect loads the active run and a completed answer", async () => {
  const app = appAs();
  const result = await request(app)
    .post("/messages")
    .send(payload())
    .expect(202);
  const history = await request(app).get("/").expect(200);
  assert.equal(history.body.runs[0].id, result.body.run.id);
  const provider = fakeProvider();
  await executeTick(result.body.run.id, { provider });
  provider.state.turns[0].status = "completed";
  await executeTick(result.body.run.id, { provider });
  const refreshed = await request(app).get("/").expect(200);
  assert.equal(refreshed.body.runs[0].status, "completed");
  assert.equal(refreshed.body.runs[0].output, provider.state.output);
});

test("background polling executes tools and restores a completed answer without webhooks", async () => {
  assert.equal(process.env.OPENAI_WEBHOOK_SECRET, undefined);
  const {
    recoverTeacherChats,
  } = require("../../../lib/queues/teacher-chat-worker");
  const result = await request(appAs())
    .post("/messages")
    .send(payload())
    .expect(202);
  const id = result.body.run.id;
  const provider = fakeProvider();
  provider.state.session.required_actions = [
    {
      type: "function_call",
      turn_id: "turn1",
      call_id: "poll-call",
      name: "get_round_summary",
      arguments: { challengeId: String(fixture.roundId) },
    },
  ];
  let ticks = 0;
  const poll = () =>
    recoverTeacherChats(async (runId) => {
      assert.equal(String(runId), id);
      ticks++;
      await executeTick(runId, { provider });
    });
  // The browser makes no progress requests while the worker polls.
  await poll();
  assert.equal(provider.state.calls, 1);
  let saved = await Run.findById(id);
  assert.equal(saved.toolResults[0].success, true);
  assert.ok(saved.nextCheckAt > new Date());
  await poll();
  assert.equal(ticks, 1);
  provider.state.session.required_actions = [];
  provider.state.turns[0].status = "completed";
  await Run.updateOne({ _id: id }, { $set: { nextCheckAt: new Date(0) } });
  await poll();
  saved = await Run.findById(id);
  assert.equal(saved.active, false);
  assert.equal(saved.status, "completed");
  await poll();
  assert.equal(ticks, 2);
  assert.equal(provider.state.created, 1);
  const refreshed = await request(appAs()).get("/").expect(200);
  assert.equal(refreshed.body.runs[0].output, provider.state.output);
});

test("an unavailable queue retains the accepted run for recovery", async () => {
  controller.enqueue = async () => {
    throw new Error("Redis unavailable");
  };
  const result = await request(appAs())
    .post("/messages")
    .send(payload())
    .expect(202);
  const saved = await Run.findById(result.body.run.id);
  assert.equal(saved.active, true);
  assert.ok(saved.nextCheckAt <= new Date());
  const provider = fakeProvider();
  await executeTick(saved._id, { provider });
  assert.equal(provider.state.created, 1);
});

test("recovery reconciles an ambiguous initial submission instead of creating twice", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  provider.create = async () => {
    provider.state.created++;
    throw new Error("response lost");
  };
  await executeTick(run._id, { provider });
  await executeTick(run._id, { provider });
  assert.equal(provider.state.created, 1);
  assert.equal((await Run.findById(run._id)).sessionId, "sess1");
});

test("required tool results survive restart and duplicate delivery without executing twice", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  provider.state.session.required_actions = [
    {
      type: "function_call",
      turn_id: "turn1",
      call_id: "call1",
      name: "get_round_summary",
      arguments: { challengeId: String(fixture.roundId) },
    },
  ];
  let executions = 0;
  const real = createTools(fixture.scope);
  const tools = {
    definitions: real.definitions,
    execute: async (...args) => {
      executions++;
      return real.execute(...args);
    },
  };
  provider.toolResult = async () => {
    provider.state.calls++;
    if (provider.state.calls === 1)
      throw new Error("disconnected after accepting result");
  };
  await executeTick(run._id, { provider, tools });
  await executeTick(run._id, { provider, tools });
  assert.equal(executions, 1);
  assert.equal(provider.state.calls, 2);
  assert.equal((await Run.findById(run._id)).toolResults.length, 1);
});

test("an idle session does not mark an unfinished turn successful", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  provider.state.session.status = "idle";
  await executeTick(run._id, { provider });
  assert.equal((await Run.findById(run._id)).active, true);
});

test("cancellation waits for provider confirmation and no further tools run", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  await executeTick(run._id, { provider });
  await request(appAs()).post(`/runs/${run._id}/cancel`).expect(200);
  provider.state.session.required_actions = [
    {
      type: "function_call",
      turn_id: "turn1",
      call_id: "call1",
      name: "get_round_summary",
      arguments: { challengeId: String(fixture.roundId) },
    },
  ];
  await executeTick(run._id, { provider });
  assert.equal(provider.state.cancelled, 1);
  assert.equal(provider.state.calls, 0);
  assert.equal((await Run.findById(run._id)).active, true);
  provider.state.turns[0].status = "cancelled";
  await executeTick(run._id, { provider });
  assert.equal((await Run.findById(run._id)).active, false);
});

test("revoked membership stops background access", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  await executeTick(run._id, { provider });
  await Enrollment.collection.updateOne(
    { ...fixture.scope },
    { $set: { isRemoved: true } },
  );
  await assert.rejects(assertTeacher(fixture.scope), /access/);
  await executeTick(run._id, { provider });
  assert.equal(provider.state.cancelled, 1);
  assert.equal(provider.state.calls, 0);
});

test("follow-up does not mistake a previous completed turn for the new response", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  await Conversation.updateOne(
    { _id: run.conversationId },
    { $set: { sessionId: "sess1" } },
  );
  provider.state.turns = [
    { id: "old2", status: "completed" },
    { id: "old1", status: "completed" },
  ];
  await executeTick(run._id, { provider });
  assert.equal((await Run.findById(run._id)).active, true);
  assert.equal(provider.state.sent, 1);
  provider.state.turns.unshift({ id: "new", status: "completed" });
  await executeTick(run._id, { provider });
  assert.equal((await Run.findById(run._id)).turnId, "new");
  assert.equal(provider.state.sent, 1);
});

test("leased runs reject duplicate workers and expired leases recover", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  await Run.updateOne(
    { _id: run._id },
    { $set: { leaseToken: "old", leaseUntil: new Date(Date.now() + 30000) } },
  );
  await executeTick(run._id, { provider });
  assert.equal(provider.state.created, 0);
  await Run.updateOne({ _id: run._id }, { $set: { leaseUntil: new Date(0) } });
  await executeTick(run._id, { provider });
  assert.equal(provider.state.created, 1);
});

test("a lost follow-up acknowledgement adopts the accepted turn without resending", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  await Conversation.updateOne(
    { _id: run.conversationId },
    { $set: { sessionId: "sess1" } },
  );
  provider.state.turns = [{ id: "previous", status: "completed" }];
  provider.send = async () => {
    provider.state.sent++;
    provider.state.turns.unshift({ id: "accepted", status: "in_progress" });
    throw new Error("acknowledgement lost");
  };
  await executeTick(run._id, { provider });
  assert.equal((await Run.findById(run._id)).submitted, false);
  await executeTick(run._id, { provider });
  const recovered = await Run.findById(run._id);
  assert.equal(recovered.submitted, true);
  assert.equal(recovered.turnId, "accepted");
  assert.equal(provider.state.sent, 1);
});

test("global capacity is held between ticks and released after completion", async () => {
  const previousLimit = process.env.TEACHER_ASSISTANT_CONCURRENCY;
  process.env.TEACHER_ASSISTANT_CONCURRENCY = "1";
  try {
    const runs = [
      await newRun(),
      await newRun({ ...fixture.scope, userId: fixture.otherTeacher }),
    ];
    const providers = [fakeProvider(), fakeProvider()];
    await Promise.all(
      runs.map((run, index) =>
        executeTick(run._id, { provider: providers[index] }),
      ),
    );
    assert.equal(
      providers.reduce((count, provider) => count + provider.state.created, 0),
      1,
    );
    const workingIndex = providers.findIndex(
      (provider) => provider.state.created,
    );
    const queuedIndex = 1 - workingIndex;
    assert.equal(
      (await Run.findById(runs[queuedIndex]._id)).startedAt,
      undefined,
    );
    await executeTick(runs[queuedIndex]._id, {
      provider: providers[queuedIndex],
    });
    assert.equal(providers[queuedIndex].state.created, 0);
    providers[workingIndex].state.turns[0].status = "completed";
    await executeTick(runs[workingIndex]._id, {
      provider: providers[workingIndex],
    });
    await executeTick(runs[queuedIndex]._id, {
      provider: providers[queuedIndex],
    });
    assert.equal(providers[queuedIndex].state.created, 1);
  } finally {
    if (previousLimit === undefined)
      delete process.env.TEACHER_ASSISTANT_CONCURRENCY;
    else process.env.TEACHER_ASSISTANT_CONCURRENCY = previousLimit;
  }
});

test("a queued turn can be cancelled without starting OpenAI work", async () => {
  const run = await newRun();
  await request(appAs()).post(`/runs/${run._id}/cancel`).expect(200);
  const provider = fakeProvider();
  await executeTick(run._id, { provider });
  const stopped = await Run.findById(run._id);
  assert.equal(stopped.status, "cancelled");
  assert.equal(stopped.active, false);
  assert.equal(provider.state.created, 0);
  assert.equal(provider.state.cancelled, 0);
});

test("large classroom pagination accounts for every enrolled student", async () => {
  const extra = Array.from({ length: 120 }, (_, index) => ({
    _id: oid(),
    clerkUserId: `extra-${index}`,
    firstName: `Student ${index}`,
    organizationMemberships: [
      { organizationId: fixture.scope.organization, role: "org:member" },
    ],
  }));
  await Member.collection.insertMany(extra);
  await Enrollment.collection.insertMany(
    extra.map((member) => ({
      ...fixture.scope,
      userId: member._id,
      role: "member",
      isRemoved: false,
    })),
  );
  const tools = createTools(fixture.scope);
  const pages = await Promise.all(
    [1, 2, 3].map((page) =>
      tools.execute("compare_students", {
        challengeId: String(fixture.roundId),
        page,
        limit: 50,
      }),
    ),
  );
  assert.equal(pages[0].total, 123);
  assert.equal(pages[2].hasMore, false);
  assert.equal(
    new Set(
      pages.flatMap((page) => page.data.map((student) => student.studentId)),
    ).size,
    123,
  );
});

test("saved session linkage is repaired before accepting a follow-up", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  await Run.updateOne(
    { _id: run._id },
    { $set: { sessionId: "sess1", submitted: true } },
  );
  provider.state.turns[0].status = "completed";
  await executeTick(run._id, { provider });
  assert.equal(
    (await Conversation.findById(run.conversationId)).sessionId,
    "sess1",
  );
  assert.equal(provider.state.created, 0);
});

test("unconfirmed initial creation eventually fails without a duplicate create", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  provider.findCreated = async () => undefined;
  await Run.updateOne(
    { _id: run._id },
    { $set: { sessionCreateRequestedAt: new Date(0), startedAt: new Date(0) } },
  );
  await executeTick(run._id, { provider });
  const saved = await Run.findById(run._id);
  assert.equal(saved.status, "failed");
  assert.equal(saved.active, false);
  assert.equal(provider.state.created, 0);
});

test("execution limits cancel provider work instead of silently unlocking a live turn", async () => {
  const run = await newRun();
  const provider = fakeProvider();
  await executeTick(run._id, { provider });
  await Run.updateOne({ _id: run._id }, { $set: { startedAt: new Date(0) } });
  await executeTick(run._id, { provider });
  assert.equal(provider.state.cancelled, 1);
  assert.equal((await Run.findById(run._id)).active, true);
  provider.state.turns[0].status = "cancelled";
  await executeTick(run._id, { provider });
  const saved = await Run.findById(run._id);
  assert.equal(saved.status, "failed");
  assert.match(saved.error, /time limit/);
});

test("signed duplicate and out-of-order webhooks only wake the existing run", async () => {
  const oldSecret = process.env.OPENAI_WEBHOOK_SECRET;
  process.env.OPENAI_WEBHOOK_SECRET = `whsec_${Buffer.from("test-only-webhook-secret").toString("base64")}`;
  try {
    const run = await newRun();
    await Run.updateOne(
      { _id: run._id },
      {
        $set: { sessionId: "sess1", nextCheckAt: new Date(Date.now() + 60000) },
      },
    );
    const app = express();
    app.use("/openai", require("../../webhooks/openai"));
    const body = JSON.stringify({
      id: "event1",
      type: "agent.session.idle",
      data: { id: "sess1" },
    });
    const now = new Date();
    const signature = new Webhook(process.env.OPENAI_WEBHOOK_SECRET).sign(
      "event1",
      now,
      body,
    );
    const headers = {
      "content-type": "application/json",
      "webhook-id": "event1",
      "webhook-timestamp": String(Math.floor(now.getTime() / 1000)),
      "webhook-signature": signature,
    };
    await request(app).post("/openai").set(headers).send(body).expect(200);
    await request(app).post("/openai").set(headers).send(body).expect(200);
    const saved = await Run.findById(run._id);
    assert.equal(saved.status, "queued");
    assert.equal(saved.active, true);
    assert.ok(saved.nextCheckAt <= new Date());
    assert.equal(await Run.countDocuments({}), 1);
    await request(app)
      .post("/openai")
      .set(headers)
      .send(body.replace("sess1", "foreign-session"))
      .expect(400);
  } finally {
    if (oldSecret === undefined) delete process.env.OPENAI_WEBHOOK_SECRET;
    else process.env.OPENAI_WEBHOOK_SECRET = oldSecret;
  }
});
