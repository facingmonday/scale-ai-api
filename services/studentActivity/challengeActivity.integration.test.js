const test = require("node:test");
const assert = require("node:assert/strict");
const {
  setupTestDb,
  teardownTestDb,
  clearCollections,
  mongoose,
} = require("../../test/helpers/db");
const Challenge = require("../challenge/challenge.model");
const Decision = require("../decision/decision.model");
const Definition = require("../variableDefinition/variableDefinition.model");
const Value = require("../variableDefinition/variableValue.model");
const Enrollment = require("../enrollment/enrollment.model");
const Ledger = require("../ledger/ledger.model");
const Notification = require("../notifications/notifications.model");
const Event = require("./activityEvent.model");
const View = require("./challengeView.model");
const tracking = require("./tracking");
const service = require("./challengeActivity.service");
const activity = require("./studentActivity.service");
const id = () => new mongoose.Types.ObjectId();
test.before(async () => {
  await setupTestDb({ replicaSet: true });
  await Promise.all([Event.init(), View.init(), Decision.init(), Value.init()]);
});
test.after(teardownTestDb);
test.beforeEach(clearCollections);

async function fixture() {
  const organization = id(),
    classroomId = id(),
    userId = id();
  await require("../classroom/classroom.model").create({
    _id: classroomId,
    name: "Activity class",
    ownership: id(),
    organization,
    createdBy: "teacher",
    updatedBy: "teacher",
  });
  await Enrollment.create({
    organization,
    classroomId,
    userId,
    role: "member",
    joinedAt: new Date("2026-01-01"),
    createdBy: "teacher",
    updatedBy: "teacher",
  });
  const challenge = await Challenge.create({
    organization,
    classroomId,
    title: "Inventory",
    week: 1,
    isPublished: true,
    automationMode: "MANUAL",
    createdBy: "teacher",
    updatedBy: "teacher",
  });
  await Definition.create({
    organization,
    classroomId,
    appliesTo: "decision",
    key: "price",
    label: "Price",
    dataType: "number",
    inputType: "number",
    defaultValue: 8,
    min: 0,
    max: 100,
    required: true,
    isActive: true,
    createdBy: "teacher",
    updatedBy: "teacher",
  });
  const scope = {
    organization,
    classroomId,
    userId,
    challengeId: challenge._id,
  };
  const options = {
    organizationId: organization,
    classroomId,
    studentId: userId,
    classroom: { name: "Test classroom" },
  };
  const submit = (method = "MANUAL") =>
    Decision.createSubmission(
      classroomId,
      challenge._id,
      userId,
      { price: 0 },
      organization,
      "student",
      { generation: { method }, studentSubmission: method === "MANUAL" },
    );
  return {
    organization,
    classroomId,
    userId,
    challenge,
    scope,
    options,
    submit,
  };
}

test("submission and default snapshots commit with answers; later student edits become manual", async () => {
  const f = await fixture();
  const decision = await f.submit("DEFAULTS");
  const first = await Event.findById(decision.lastActivityEventId).lean();
  assert.equal(first.action, "decision_generated");
  assert.equal(first.answers.defaults["decision:price"], 8);
  await Definition.updateOne(
    { classroomId: f.classroomId },
    { defaultValue: 22, label: "Edited price" },
  );
  await Decision.updateSubmission(
    f.classroomId,
    f.challenge._id,
    f.userId,
    { price: 4 },
    f.organization,
    "student",
  );
  const report = await service.loadReport(f.options);
  assert.equal(report.rows[0].status, "MANUAL");
  assert.ok(report.rows[0].studentSubmittedAt);
  const detail = await service.loadReport({
    ...f.options,
    challengeId: f.challenge._id,
  });
  assert.equal(detail.rows[0].defaultsSource, "captured");
  assert.equal(detail.rows[0].answers[0].defaultValue, 22);
  assert.equal(
    (await Event.findById(first._id)).answers.defaults["decision:price"],
    8,
  );
});
test("audit failure rolls back both creation and accepted-answer updates", async (t) => {
  const f = await fixture();
  const mock = t.mock.method(Event, "create", async () => {
    throw Error("Audit unavailable");
  });
  await assert.rejects(f.submit(), /Audit unavailable/);
  assert.equal(await Decision.countDocuments(), 0);
  assert.equal(await Value.countDocuments({ appliesTo: "decision" }), 0);
  mock.mock.restore();
  await f.submit();
  t.mock.method(Event, "create", async () => {
    throw Error("Audit unavailable");
  });
  await assert.rejects(
    Decision.updateSubmission(
      f.classroomId,
      f.challenge._id,
      f.userId,
      { price: 77 },
      f.organization,
      "student",
    ),
    /Audit unavailable/,
  );
  assert.equal(
    (
      await Value.findOne({
        classroomId: f.classroomId,
        appliesTo: "decision",
      }).lean()
    ).value,
    0,
  );
  assert.equal(await Event.countDocuments({ action: "submit" }), 1);
});
test("concurrent views retain one first-view event and advance last-view time", async () => {
  const f = await fixture();
  await Promise.all([
    tracking.recordView(f.scope, "student"),
    tracking.recordView(f.scope, "student"),
  ]);
  const first = await View.findOne(f.scope).lean();
  await tracking.recordView(f.scope, "student");
  const last = await View.findOne(f.scope).lean();
  assert.equal(await View.countDocuments(f.scope), 1);
  assert.equal(
    await Event.countDocuments({ ...f.scope, action: "first_view" }),
    1,
  );
  assert.deepEqual(first.firstViewedAt, last.firstViewedAt);
  assert.ok(last.lastViewedAt >= first.lastViewedAt);
});
test("lifecycle saves preserve true opening, locking and reopening times without duplicates", async () => {
  const f = await fixture();
  let challenge = await Challenge.findById(f.challenge._id);
  assert.equal(
    challenge.activityHistory,
    undefined,
    "Student/default queries do not expose instructor audit data",
  );
  challenge.isLockedForStudents = true;
  await challenge.save();
  await challenge.beginResultCalculation("teacher");
  let stored = await Challenge.findById(challenge._id)
    .select("+activityHistory")
    .lean();
  assert.deepEqual(
    stored.activityHistory.map((e) => e.action),
    ["opened", "submissions_closed"],
  );
  await challenge.open("teacher");
  await challenge.open("teacher");
  stored = await Challenge.findById(challenge._id)
    .select("+activityHistory")
    .lean();
  assert.deepEqual(
    stored.activityHistory.map((e) => e.action),
    ["opened", "submissions_closed", "reopened"],
  );
  const report = await service.loadReport(f.options);
  assert.equal(report.rows[0].closedAt, null);
  assert.equal(report.rows[0].status, "PENDING");
});
test("skip reconciliation waits for closure, excludes decisions, and recovers idempotently", async () => {
  const f = await fixture(),
    other = id();
  f.challenge.participationRun = {
    id: "run",
    policy: "SKIP",
    eligibleStudentIds: [f.userId, other],
    startedAt: new Date(),
    actor: "teacher",
  };
  await f.challenge.save();
  await tracking.reconcileSkips(f.challenge._id, f.organization);
  assert.equal(await Event.countDocuments({ action: "skipped" }), 0);
  await Decision.collection.insertOne({
    organization: f.organization,
    classroomId: f.classroomId,
    challengeId: f.challenge._id,
    userId: other,
    generation: { method: "MANUAL" },
  });
  await f.challenge.beginResultCalculation("teacher");
  await tracking.recoverSkips();
  await tracking.recoverSkips();
  assert.equal(await Event.countDocuments({ action: "skipped" }), 1);
  const report = await service.loadReport(f.options);
  assert.equal(report.rows[0].dueAt, null);
  assert.equal(report.rows[0].status, "SKIPPED");
  assert.equal(report.rows[0].inferred, false);
  await f.challenge.open("teacher");
  assert.equal((await service.loadReport(f.options)).rows[0].status, "PENDING");
  const reopened = await Challenge.findById(f.challenge._id)
    .select("+participationHistory")
    .lean();
  assert.equal(reopened.participationHistory[0].id, "run");
  assert.equal(reopened.participationHistory[0].policy, "SKIP");
  assert.equal(reopened.participationHistory[0].eligibleStudentIds.length, 2);
});
test("published-only report includes legacy skips and unknown provenance without leaking another classroom", async () => {
  const f = await fixture();
  await Challenge.collection.insertMany([
    {
      _id: id(),
      organization: f.organization,
      classroomId: f.classroomId,
      title: "Legacy skip",
      week: 2,
      isPublished: true,
      isClosed: true,
      missingSubmissionPolicy: "SKIP",
      closeSubmissionsAt: new Date("2026-02-01"),
    },
    {
      _id: id(),
      organization: f.organization,
      classroomId: f.classroomId,
      title: "Future",
      week: 3,
      isPublished: true,
      publishAt: new Date("2099-01-01"),
    },
    {
      _id: id(),
      organization: f.organization,
      classroomId: id(),
      title: "Other class",
      week: 9,
      isPublished: true,
    },
    {
      _id: id(),
      organization: f.organization,
      classroomId: f.classroomId,
      title: "Draft",
      week: 4,
      isPublished: false,
    },
  ]);
  await Decision.collection.insertOne({ ...f.scope, _id: id() });
  const report = await service.loadReport(f.options);
  assert.deepEqual(
    report.rows.map((r) => r.title),
    ["Legacy skip", "Inventory"],
  );
  assert.equal(report.rows[0].status, "SKIPPED");
  assert.deepEqual(report.rows[0].dueAt, new Date("2026-02-01"));
  assert.equal(report.rows[0].inferred, true);
  assert.equal(report.rows[1].status, "UNKNOWN");
  assert.equal(report.rows[1].studentSubmittedAt, null);
  await assert.rejects(
    service.loadReport({ ...f.options, studentId: id() }),
    /not associated/,
  );
  await assert.rejects(
    service.loadReport({ ...f.options, organizationId: id() }),
    /not associated/,
  );
});
test("canonical ledger excludes failed/pending work, retains unreleased results, and orders by challenge sequence", async () => {
  const f = await fixture();
  const decision = await f.submit();
  const ledgerId = id();
  await Decision.updateOne(
    { _id: decision._id },
    { processingStatus: "completed", ledgerEntryId: ledgerId },
  );
  await Ledger.collection.insertOne({
    _id: ledgerId,
    ...f.scope,
    decisionId: decision._id,
    metrics: { revenue: 5, cash: 105 },
    createdDate: new Date("2026-03-01"),
  });
  await Challenge.updateOne(
    { _id: f.challenge._id },
    { feedbackReleaseMode: "MANUAL", isFeedbackReleased: false },
  );
  const second = id(),
    secondDecision = id();
  await Challenge.collection.insertOne({
    _id: second,
    organization: f.organization,
    classroomId: f.classroomId,
    isPublished: true,
    week: 2,
    title: "Week two",
    isClosed: true,
    feedbackReleaseMode: "IMMEDIATE",
  });
  await Decision.collection.insertOne({
    ...f.scope,
    _id: secondDecision,
    challengeId: second,
    processingStatus: "completed",
    generation: { method: "MANUAL" },
  });
  await Ledger.collection.insertOne({
    ...f.scope,
    _id: id(),
    challengeId: second,
    decisionId: secondDecision,
    metrics: { revenue: 6, cash: 111 },
    createdDate: new Date("2026-02-01"),
  });
  let report = await service.loadReport(f.options);
  assert.deepEqual(
    report.ledger.entries.map((e) => e.metrics.cash),
    [111, 105],
  );
  assert.equal(report.ledger.unreleasedCount, 1);
  await Decision.updateOne(
    { _id: decision._id },
    { processingStatus: "failed" },
  );
  report = await service.loadReport(f.options);
  assert.equal(report.ledger.entries.length, 1);
});
test("instructor log merges audit/lifecycle/receipts without duplicate submissions or exposing audit data to student log", async () => {
  const f = await fixture();
  const decision = await f.submit();
  await Notification.collection.insertOne({
    organization: f.organization,
    recipient: { id: f.userId },
    templateSlug: "decision-receipt",
    decisionReceipt: {
      classroomId: f.classroomId,
      challengeId: f.challenge._id,
      decisionId: decision._id,
      activityEventId: decision.lastActivityEventId,
      kind: "submit",
      savedAt: new Date(),
    },
  });
  const teacher = await activity.getActivity({
    ...f.options,
    offset: 0,
    limit: 50,
    includeAudit: true,
  });
  assert.equal(teacher.data.filter((e) => e.action === "submit").length, 1);
  assert.ok(teacher.data.some((e) => e.action === "opened"));
  const student = await activity.getActivity({
    ...f.options,
    offset: 0,
    limit: 50,
  });
  assert.equal(student.data.length, 1);
  assert.equal(student.data[0].action, "submit");
});

test("scheduled publication records the actual opening and failed lifecycle saves leave no false events", async () => {
  const f = await fixture();
  await f.challenge.unpublish("teacher");
  f.challenge.publishMode = "SCHEDULED";
  f.challenge.publishAt = new Date("2099-01-01");
  await f.challenge.save();
  await f.challenge.publish("teacher");
  let stored = await Challenge.findById(f.challenge._id)
    .select("+activityHistory")
    .lean();
  assert.deepEqual(
    stored.activityHistory.map((e) => e.action),
    ["opened", "unpublished"],
  );
  f.challenge.publishAt = new Date("2020-01-01");
  await f.challenge.save();
  await f.challenge.publish("automation_system");
  stored = await Challenge.findById(f.challenge._id)
    .select("+activityHistory")
    .lean();
  assert.equal(stored.activityHistory.at(-1).action, "reopened");
  assert.ok(stored.activityHistory.at(-1).at > f.challenge.publishAt);
  const before = stored.activityHistory;
  await mongoose.connection.db.command({
    collMod: Challenge.collection.name,
    validator: { updatedBy: { $ne: "blocked" } },
    validationLevel: "strict",
    validationAction: "error",
  });
  try {
    await assert.rejects(f.challenge.beginResultCalculation("blocked"), {
      code: 121,
    });
  } finally {
    await mongoose.connection.db.command({
      collMod: Challenge.collection.name,
      validator: {},
    });
  }
  stored = await Challenge.findById(f.challenge._id)
    .select("+activityHistory")
    .lean();
  assert.equal(stored.isClosed, false);
  assert.deepEqual(stored.activityHistory, before);
});

test("canceled runs never create skips and policy application is later than an earlier submission lock", async () => {
  const f = await fixture();
  f.challenge.isLockedForStudents = true;
  await f.challenge.save();
  // Separate policy application from the already-recorded lock.
  const old = new Date("2026-01-01");
  await Challenge.updateOne(
    { _id: f.challenge._id },
    { $set: { "activityHistory.1.at": old } },
  );
  const challenge = await Challenge.findById(f.challenge._id);
  challenge.participationRun = {
    id: "run",
    policy: "SKIP",
    eligibleStudentIds: [f.userId],
    startedAt: new Date(),
    actor: "teacher",
  };
  await challenge.save();
  await challenge.beginResultCalculation("teacher");
  await tracking.reconcileSkips(challenge._id, f.organization);
  const skip = await Event.findOne({ action: "skipped" }).lean();
  assert.ok(skip.at > old);
  await Event.deleteMany({ action: "skipped" });
  await Challenge.updateOne(
    { _id: challenge._id },
    {
      $set: {
        calculationCancelledAt: new Date(Date.now() + 1000),
        "participationRun.reconciledAt": null,
      },
    },
  );
  await tracking.recoverSkips();
  assert.equal(await Event.countDocuments({ action: "skipped" }), 0);
});

test("reset retains audit history and initial balance, clears only this student's current work, and blocks active processing", async (t) => {
  const f = await fixture();
  const decision = await f.submit();
  const other = id();
  await tracking.recordView(f.scope, "student");
  await Ledger.collection.insertMany([
    { _id: id(), ...f.scope, decisionId: decision._id, metrics: { cash: 20 } },
    { _id: id(), ...f.scope, challengeId: null, metrics: { cash: 10 } },
    { _id: id(), ...f.scope, userId: other, metrics: { cash: 30 } },
  ]);
  const Classroom = require("../classroom/classroom.model");
  const controller = require("./challengeActivity.controller");
  const processing = require("../job/lib/challengeProcessing");
  t.mock.method(
    Classroom,
    "validateAdminAccess",
    async () => f.options.classroom,
  );
  t.mock.method(processing, "withChallengeLock", async (_id, action) =>
    action(),
  );
  const busy = t.mock.method(processing, "hasActiveWork", async () => true);
  const request = {
    params: { studentId: String(f.userId) },
    query: { classroomId: String(f.classroomId) },
    organization: { _id: f.organization },
    clerkUser: { id: "teacher" },
  };
  const response = () => ({
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
    },
  });
  let res = response();
  await controller.reset(request, res);
  assert.equal(res.statusCode, 409);
  assert.equal(await Decision.countDocuments(), 1);
  busy.mock.mockImplementation(async () => false);
  res = response();
  await controller.reset(request, res);
  assert.equal(res.statusCode, 200);
  assert.equal(await Decision.countDocuments(), 0);
  assert.equal(await Value.countDocuments({ appliesTo: "decision" }), 0);
  assert.equal(await Event.countDocuments({ action: "submit" }), 1);
  assert.equal(await Event.countDocuments({ action: "decisions_reset" }), 1);
  assert.equal(await View.countDocuments(f.scope), 0);
  assert.equal(await Event.countDocuments({ action: "first_view" }), 1);
  assert.equal(await Ledger.countDocuments({ userId: f.userId }), 1);
  assert.equal(await Ledger.countDocuments({ userId: other }), 1);
  await Challenge.updateOne(
    { _id: f.challenge._id },
    { isClosed: true, closeSubmissionsAt: new Date() },
  );
  const report = await service.loadReport(f.options);
  assert.equal(report.rows[0].status, "MISSING");
  assert.equal(report.rows[0].studentSubmittedAt, null);
  assert.equal(report.rows[0].firstViewedAt, null);
  assert.equal(
    report.ledger.updatedAt,
    null,
    "Missing timestamps must not become 1970",
  );
  assert.equal(report.ledger.initial.metrics.cash, 10);
  await tracking.recordView(f.scope, "student");
  assert.equal(
    await Event.countDocuments({ action: "first_view" }),
    2,
    "A view after reset starts fresh tracking and preserves earlier audit history",
  );
  await tracking.deleteTracking({
    organization: f.organization,
    classroomId: f.classroomId,
  });
  assert.equal(await Event.countDocuments(), 0);
});

test("scheduled submission locks record the automation actor and actual server time", async () => {
  const f = await fixture();
  await Challenge.collection.updateOne(
    { _id: f.challenge._id },
    {
      $set: {
        automationMode: "FULL",
        closeSubmissionsAt: new Date("2026-01-01"),
      },
    },
  );
  await Challenge.closeDueSubmissions(new Date());
  const stored = await Challenge.findById(f.challenge._id)
    .select("+activityHistory")
    .lean();
  assert.equal(stored.activityHistory.at(-1).action, "submissions_closed");
  assert.equal(stored.activityHistory.at(-1).source, "automation");
  assert.ok(stored.activityHistory.at(-1).at > stored.closeSubmissionsAt);
});

test("permanent deletion removes tracking and the student's identifiers from current and archived rosters", async () => {
  const f = await fixture();
  const other = id();
  await tracking.recordView(f.scope, "student");
  await Challenge.updateOne(
    { _id: f.challenge._id },
    {
      $set: {
        participationRun: {
          id: "current",
          policy: "SKIP",
          eligibleStudentIds: [f.userId, other],
        },
        participationHistory: [
          {
            id: "older",
            policy: "SKIP",
            eligibleStudentIds: [f.userId, other],
          },
        ],
      },
    },
  );
  await tracking.deleteTracking({ userId: f.userId });
  const stored = await Challenge.findById(f.challenge._id)
    .select("+participationRun +participationHistory")
    .lean();
  assert.deepEqual(stored.participationRun.eligibleStudentIds.map(String), [
    String(other),
  ]);
  assert.deepEqual(
    stored.participationHistory[0].eligibleStudentIds.map(String),
    [String(other)],
  );
  assert.equal(await Event.countDocuments(), 0);
  assert.equal(await View.countDocuments(), 0);
});

test("committed submission versions are available with no email and with private grade history isolated",async()=>{
 const f=await fixture();
 await f.submit();
 await Decision.updateSubmission(f.classroomId,f.challenge._id,f.userId,{price:6},f.organization,"student");
 const {history}=require("./submissions");
 const {GradeAdjustment}=require("../grading/grading.model");
 await GradeAdjustment.collection.insertOne({...f.scope,history:[{at:new Date(),actor:"staff",mode:"POINTS",points:3,reason:"private reason"}]});
 const student=await history(f.options,false);
 assert.deepEqual(student.entries.map(e=>e.answers.variables.price),[0,6]);
 assert.ok(student.entries.every(e=>!e.receipt&&!e.actor&&!e.answers.defaults));
 assert.ok(!JSON.stringify(student).includes("private reason"));
 const admin=await history({...f.options,challengeId:f.challenge._id},true);
 assert.ok(admin.entries.some(e=>e.reason==="private reason"));
 assert.ok(admin.entries.some(e=>e.action==="opened"));
 assert.equal(+admin.first,+student.entries[0].at);
 assert.equal(+admin.latest,+student.entries[1].at);
 await assert.rejects(history({...f.options,organizationId:id()},false),/Student not found/);
});
