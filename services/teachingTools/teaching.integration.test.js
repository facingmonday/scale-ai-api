const { test, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const {
  setupTestDb,
  teardownTestDb,
  clearCollections,
  mongoose,
} = require("../../test/helpers/db");
const { randomUUID } = require("node:crypto");
const JSZip = require("jszip");
const Run = require("./run.model");
const settings = require("./settings");
const { schedule, invalidate, onRelease } = require("./schedule");
const { workNext, dispatchNext } = require("./worker");
const { results, downloadKey } = require("./results");
const Event = require("../job/ledgerCompletionEvent.model");
const Job = require("../job/job.model");
const Challenge = require("../challenge/challenge.model");
const Ledger = require("../ledger/ledger.model");
const Profile = require("../profile/profile.model");
const Decision = require("../decision/decision.model");
const Metric = require("../metricDefinition/metricDefinition.model");
const File = require("../files/files.model");
const Template = require("../classroomTemplate/classroomTemplate.model");
const access = require("../files/access");
const storage = require("../../lib/spaces");
const client = require("../../lib/openai");
const oid = () => new mongoose.Types.ObjectId();
const org = oid(),
  room = { organization: org, classroomId: oid() },
  userId = oid();
const author = { createdBy: "teacher", updatedBy: "teacher" };
const objects = new Map(),
  requests = [];
const originalBucket = process.env.SPACES_BUCKET;

before(async () => {
  process.env.SPACES_BUCKET = "test-only";
  await setupTestDb();
  await Promise.all([Run, File, Event, Metric].map((model) => model.init()));
});
after(async () => {
  if (originalBucket) process.env.SPACES_BUCKET = originalBucket;
  else delete process.env.SPACES_BUCKET;
  await teardownTestDb();
});
beforeEach(async (t) => {
  await clearCollections();
  requests.length = 0;
  objects.clear();
  t.mock.method(storage, "writeVaultFile", async (_, key, data) =>
    objects.set(key, data),
  );
  t.mock.method(storage, "deleteFile", async (_, key) => objects.delete(key));
  t.mock.method(client.chat.completions, "create", async (request) => {
    requests.push(request);
    const schema = request.response_format.json_schema;
    const output = Object.fromEntries(
      schema.schema.required.map((key) => [
        key,
        key === "topic"
          ? "Opportunity cost"
          : "Consider the cost of the next best alternative.",
      ]),
    );
    return { choices: [{ message: { content: JSON.stringify(output) } }] };
  });
});
afterEach((t) => t.mock.restoreAll());

async function fixture({ empty = false } = {}) {
  const _id = oid();
  const query = { ...room, challengeId: _id };
  await Challenge.collection.insertOne({
    ...room,
    ...author,
    _id,
    title: "Blueberry orchard",
    week: 2,
    description: "Select a shipment size for the next order.",
    isPublished: true,
    isClosed: true,
    feedbackReleaseMode: "MANUAL",
    automationStatus: "processing",
  });
  await Metric.create({
    ...room,
    ...author,
    key: "customTime",
    label: "Delivery time",
    format: "units",
    aggregation: "avg",
    dataType: "number",
    leaderboardSortDirection: "asc",
    displayIn: { studentLeaderboard: true },
  });
  if (!empty) {
    const decisionId = oid();
    await Decision.collection.insertOne({
      ...query,
      userId,
      _id: decisionId,
      generation: { method: "DEFAULTS" },
    });
    await Job.collection.insertOne({
      ...query,
      userId,
      decisionId,
      status: "completed",
      dryRun: false,
    });
    await Ledger.collection.insertOne({
      ...query,
      userId,
      decisionId,
      metrics: { customTime: 0 },
      summary: "secret notes",
    });
    await Profile.collection.insertOne({
      ...room,
      userId,
      shopName: "Maple Market",
      studentId: "student-secret",
    });
  }
  const { event } = await Event.recordChallengeLedgersComplete(_id, {
    enqueue: false,
  });
  assert.ok(event.teachingDue);
  assert.equal(await dispatchNext(), true);
  return Challenge.findById(_id).lean();
}
async function slides(key) {
  const zip = await JSZip.loadAsync(objects.get(key));
  const parts = zip.file(/^ppt\/slides\/slide\d+\.xml$/);
  assert.ok(parts.length >= 2);
  return (await Promise.all(parts.map((p) => p.async("string")))).join("");
}

test("completion produces separate, private native files before feedback and honors changing leaderboard permissions", async () => {
  const challenge = await fixture();
  assert.equal(await dispatchNext(), false);
  const workers = await Promise.all([workNext(), workNext()]);
  assert.equal(workers.filter(Boolean).length, 1);
  const run = await Run.findOne().lean();
  for (const tool of settings.tools)
    assert.equal(run[tool].status, "ready", tool);
  assert.equal(
    requests.filter(
      (r) => r.response_format.json_schema.name === "teaching_concept",
    ).length,
    1,
  );
  const lessonInput = requests.find(
    (r) => r.response_format.json_schema.name === "concept_lesson",
  ).messages[1].content;
  assert.doesNotMatch(lessonInput, /Blueberry|Maple|secret|customTime/);
  const discussion = requests.find(
    (r) => r.response_format.json_schema.name === "teaching_discussion",
  ).messages;
  assert.match(discussion[0].content, /first round and the semester baseline/);
  const [metric] = JSON.parse(discussion[1].content).results.metrics;
  assert.deepEqual(Object.keys(metric).sort(), ["current", "label"]);
  assert.equal(metric.label, "Delivery time");
  assert.doesNotMatch(JSON.stringify(requests), /secret|Maple Market/);
  const files = await File.find().lean();
  assert.equal(files.length, 3);
  assert.equal((await results(run)).automated, 1);
  for (const f of files) {
    assert.equal(f.visibility, "teachers");
    if (f.teachingTool !== "debrief") {
      assert.equal(objects.get(f.key).subarray(0, 5).toString(), "%PDF-");
      if (f.teachingTool === "lesson")
        assert.doesNotMatch(
          f.name + objects.get(f.key).toString("latin1"),
          /Blueberry|Maple Market|secret/,
        );
    }
  }
  const deck = files.find((f) => f.teachingTool === "debrief");
  const privateText = await slides(deck.key);
  assert.match(privateText, /Delivery time/);
  assert.doesNotMatch(privateText, /Maple Market|secret/);
  await Challenge.updateOne(
    { _id: challenge._id },
    { $set: { isFeedbackReleased: true } },
  );
  await onRelease(challenge);
  await workNext();
  const updated = await File.findById(deck._id).lean();
  assert.match(await slides(updated.key), /Maple Market/);
  assert.doesNotMatch(await slides(updated.key), /student-secret|secret notes/);
  assert.equal(await downloadKey(updated), updated.key);
  await settings.save({}, "platform", { master: false }, "admin");
  await Metric.updateOne(room, {
    $set: { "displayIn.studentLeaderboard": false },
  });
  assert.equal(await downloadKey(updated), updated.anonymousKey);
  assert.doesNotMatch(await slides(updated.anonymousKey), /Maple Market/);
  assert.equal(await File.countDocuments(), 3);
  await assert.rejects(schedule(challenge, { tool: "lesson" }), {
    statusCode: 403,
  });
  assert.equal(await workNext(), false);
  const req = {
    activeClassroom: { _id: room.classroomId },
    user: { _id: userId },
    organization: { _id: org },
    classroomRole: "admin",
    enrollment: { ...room, userId, role: "admin", isRemoved: false },
    clerkUser: { id: "teaching-tools" },
  };
  assert.equal(await File.countDocuments(access.visible(req)), 3);
  for (const overrides of [
    { platform: true },
    { classroomRole: "member" },
    { enrollment: null },
    { activeClassroom: { _id: oid() } },
  ]) {
    assert.equal(
      await File.countDocuments(access.visible({ ...req, ...overrides })),
      0,
    );
  }
  assert.doesNotMatch(
    JSON.stringify(access.present(updated)),
    /anonymousKey|standingsHash|organizations\//,
  );
});

test("disabled tools stay stopped across rapid toggles and a guide works without the lesson", async () => {
  await settings.save(room, "classroom", { lesson: false }, "teacher");
  await settings.save(room, "classroomAdmin", { guide: false }, "admin");
  assert.equal((await settings.read(room)).blocked.guide, "classroomAdmin");
  await settings.save(room, "classroomAdmin", { guide: true }, "admin");
  await fixture();
  await settings.save(
    { organization: org },
    "organization",
    { debrief: false },
    "admin",
  );
  assert.equal(
    (await settings.read({ organization: oid() })).effective.debrief,
    true,
  );
  await settings.save(
    { organization: org },
    "organization",
    { debrief: true },
    "admin",
  );
  await workNext();
  assert.deepEqual(await File.distinct("teachingTool"), ["guide"]);
  assert.equal(requests.length, 2);
  const effects = await settings.read(room);
  assert.equal(effects.effective.lesson, false);
  assert.equal(effects.effective.debrief, true);
  await assert.rejects(
    settings.save(room, "classroom", { master: "on" }, "teacher"),
    { statusCode: 400 },
  );
});

test("zero submissions produce a lesson and explicit empty summaries", async () => {
  await fixture({ empty: true });
  await workNext();
  const run = await Run.findOne().lean();
  assert.equal(run.guide.status, "empty");
  assert.equal(run.debrief.status, "empty");
  assert.deepEqual(await File.distinct("teachingTool"), ["lesson"]);
});

test("semester bounds survive a later round and invalidation marks only results", async () => {
  const prior = oid();
  await Challenge.collection.insertOne({
    _id: prior,
    ...room,
    isPublished: true,
    isClosed: true,
    automationStatus: "processed",
    automatedProcessedAt: new Date(1),
    week: 1,
  });
  await Ledger.collection.insertOne({
    ...room,
    challengeId: prior,
    userId,
    metrics: { customTime: 8 },
  });
  const challenge = await fixture();
  await workNext();
  await Ledger.collection.insertOne({
    ...room,
    challengeId: oid(),
    userId,
    metrics: { customTime: 999 },
  });
  await schedule(challenge, { tool: "guide" });
  await workNext();
  const run = await Run.findOne().lean();
  assert.equal((await results(run)).metrics[0].semester.value, "4");
  const discussion = requests.findLast(
    (r) => r.response_format.json_schema.name === "teaching_discussion",
  ).messages;
  assert.doesNotMatch(discussion[0].content, /first round/);
  const [metric] = JSON.parse(discussion[1].content).results.metrics;
  assert.equal(metric.semester.value, "4");
  assert.equal(metric.trend.length, 2);
  await invalidate({ challengeId: prior, organizationId: org });
  assert.equal(await File.countDocuments({ outdated: true }), 2);
  assert.equal(
    await File.countDocuments({ outdated: true, teachingTool: "lesson" }),
    0,
  );
});

test("Supply Chain seed upgrade adds missing definitions once and preserves local definitions", async () => {
  const key = Template.GLOBAL_DEFAULT_KEY;
  const definitions = Template.getPizzaShopMetricDefinitions().slice(0, 7);
  for (const organization of [null, org]) {
    await Template.create({
      organization,
      key,
      label: "Existing",
      version: 4,
      ...author,
      payload: {
        metricDefinitions: [
          ...definitions,
          { key: "grossMargin", label: "Custom", aiPromptRule: randomUUID() },
        ],
      },
    });
  }
  await Template.ensureGlobalDefaultTemplate();
  await Template.copyGlobalToOrganization(org, "admin");
  await Template.copyGlobalToOrganization(org, "admin");
  for (const template of await Template.find({ key }).lean()) {
    const metrics = template.payload.metricDefinitions;
    for (const key of [
      "grossMargin",
      "inventoryPurchased",
      "inventoryOnHand",
      "dryWaste",
      "refrigeratedWaste",
    ]) {
      assert.equal(metrics.filter((m) => m.key === key).length, 1);
      assert.ok(metrics.find((m) => m.key === key).aiPromptRule);
    }
    assert.equal(metrics.find((m) => m.key === "grossMargin").label, "Custom");
  }
});

test("real routes separate administrator controls from assigned teacher file access and protect attachments", async (t) => {
  const express = require("express");
  const request = require("supertest");
  const { clerkClient } = require("@clerk/express");
  const {
    createOrganization,
    createClassroom,
    createMember,
  } = require("../../test/helpers/factories");
  const Enrollment = require("../enrollment/enrollment.model");
  const original = process.env.SCALE_PLATFORM_ADMIN_USER_IDS;
  process.env.SCALE_PLATFORM_ADMIN_USER_IDS = "operator";
  t.after(() => {
    if (original) process.env.SCALE_PLATFORM_ADMIN_USER_IDS = original;
    else delete process.env.SCALE_PLATFORM_ADMIN_USER_IDS;
  });
  const school = await createOrganization({
    _id: org,
    privateMetadata: { scaleWorkspace: process.env.SCALE_WORKSPACE_ID },
  });
  const teacher = await createMember({ clerkUserId: "teacher" });
  await createMember({ clerkUserId: "operator" });
  await createMember({ clerkUserId: "other" });
  const classroom = await createClassroom(org, {
    _id: room.classroomId,
    ownership: teacher._id,
  });
  await Enrollment.enrollUser(
    classroom.id,
    teacher._id,
    "admin",
    org,
    "teacher",
  );
  t.mock.method(
    Object.getPrototypeOf(clerkClient.users),
    "getUser",
    async (id) => ({ id, twoFactorEnabled: true }),
  );
  t.mock.method(
    Object.getPrototypeOf(clerkClient.organizations),
    "getOrganizationMembershipList",
    async ({ organizationId, userId }) => ({
      data: [
        {
          organization: { id: organizationId },
          id: "mem_" + userId[0],
          createdAt: Date.now(),
          updatedAt: Date.now(),
          publicUserData: { userId: userId[0] },
          privateMetadata: { scaleTeacherOrganization: organizationId },
          role: "org:member",
        },
      ],
    }),
  );
  const app = express();
  app.use(express.json(), (req, res, next) => {
    req.auth = () => ({
      tokenType: "session_token",
      isAuthenticated: true,
      userId: req.get("actor"),
      orgId: school.clerkOrganizationId,
      sessionClaims: { fva: [1, 1] },
    });
    next();
  });
  app.use("/platform", require("../platform"));
  app.use("/tools", require("./index"));
  app.use("/files", require("../files"));
  const api = request(app);
  const challenge = await fixture();
  await workNext();
  const target = "/tools/" + challenge._id;
  const headers = { actor: "teacher", "x-classroom": classroom.id };
  const admin = {
    ...headers,
    actor: "operator",
    "x-platform-organization": school.id,
  };
  await api
    .get(target)
    .set({ ...headers, actor: "other" })
    .expect(403);
  await api.get(target).set(admin).expect(403);
  await api
    .patch("/platform/teaching-tools")
    .set(headers)
    .send({ master: false })
    .expect(403);
  const root = "/platform/organizations/" + school.id;
  await api
    .patch(root + "/classrooms/" + oid() + "/teaching-tools")
    .set(admin)
    .send({ master: false })
    .expect(404);
  await api
    .patch(root + "/classrooms/" + classroom.id + "/teaching-tools")
    .set(admin)
    .send({ guide: false })
    .expect(200);
  await api
    .patch(root + "/teaching-tools")
    .set(admin)
    .send({ debrief: false })
    .expect(200);
  await api
    .patch("/tools/settings")
    .set(headers)
    .send({ lesson: false })
    .expect(200);
  const listing = (await api.get(target).set(headers).expect(200)).body.data;
  assert.equal(listing.files.length, 3);
  assert.deepEqual(listing.status, {
    lesson: "off",
    guide: "off",
    debrief: "off",
  });
  await api
    .post(target + "/generate/debrief")
    .set(headers)
    .expect(403);
  const file = "/files/" + listing.files[0]._id;
  await api.put(file).set(headers).send({ visibility: "everyone" }).expect(404);
  await api
    .post(file + "/copy")
    .set(headers)
    .send({ targetClassroomId: classroom.id })
    .expect(404);
  await api
    .get(file + "/download")
    .set(admin)
    .expect(404);
  t.mock.method(storage, "readVaultFile", (_, key) =>
    require("node:stream").Readable.from(objects.get(key)),
  );
  await api
    .get(file + "/download")
    .set(headers)
    .expect(200);
  const privateFile = await File.create({
    ...room,
    ...author,
    key: "private",
    visibility: "teachers",
    name: "guide.pdf",
  });
  const shared = await File.create({
    ...room,
    ...author,
    key: "shared",
    visibility: "everyone",
  });
  await api
    .post(target + "/resources/" + shared.id)
    .set(headers)
    .expect(404);
  await api
    .post(target + "/resources/" + privateFile.id)
    .set(headers)
    .expect(200);
  assert.equal((await api.get(target).set(headers)).body.data.files.length, 4);
  await api
    .delete(target + "/resources/" + privateFile.id)
    .set(headers)
    .expect(200);
  assert.equal((await api.get(target).set(headers)).body.data.files.length, 3);
  await Enrollment.updateOne(
    { ...room, userId: teacher._id },
    { $set: { isRemoved: true } },
  );
  await api
    .get(file + "/download")
    .set(headers)
    .expect(403);
});

test("a tool switched off during storage cannot publish or replace its previously saved file", async () => {
  const challenge = await fixture();
  await workNext();
  const before = await File.findOne({ teachingTool: "lesson" }).lean();
  const savedCount = objects.size;
  await schedule(challenge, { tool: "lesson" });
  storage.writeVaultFile.mock.mockImplementationOnce(async (_, key, data) => {
    objects.set(key, data);
    await settings.save(room, "classroom", { lesson: false }, "teacher");
  });
  await workNext();
  assert.equal((await File.findById(before._id)).key, before.key);
  assert.equal(objects.size, savedCount);
  assert.equal((await Run.findOne()).lesson.status, "off");
  assert.equal(await workNext(), false);
});

test("a failed file retries on its own after the other two have finished", async (t) => {
  const writer = require("./content");
  const write = writer.guide;
  let calls = 0;
  t.mock.method(writer, "guide", async (...args) => {
    if (++calls === 1) throw new Error("temporary failure");
    return write(...args);
  });
  await fixture();
  await workNext();
  const first = await File.find().lean();
  assert.deepEqual(first.map((f) => f.teachingTool).sort(), [
    "debrief",
    "lesson",
  ]);
  assert.equal((await Run.findOne()).guide.status, "pending");
  await Run.updateOne(room, { $set: { due: new Date() } });
  await workNext();
  assert.equal(await File.countDocuments(), 3);
  for (const f of first) assert.equal((await File.findById(f._id)).key, f.key);
  assert.equal(calls, 2);
});

test("only recalculating results refreshes the metric definitions and it preserves the original semester cutoff", async () => {
  const challenge = await fixture();
  await workNext();
  const challengeId = challenge._id;
  await Metric.updateOne(room, {
    $set: {
      label: "Total delivery cost",
      format: "currency",
      aggregation: "sum",
      aiPromptRule: "Actual shipping expense",
    },
  });
  await schedule(challenge, { tool: "debrief" });
  await workNext();
  assert.equal((await Run.findOne()).definitions[0].label, "Delivery time");
  await Challenge.collection.insertOne({
    ...room,
    week: 3,
    isPublished: true,
    isClosed: true,
    automatedProcessedAt: new Date(),
    automationStatus: "processed",
  });
  await require("../challenge/lib/challengeDebriefService").resetChallengeDebriefForRerun(
    { challengeId, organizationId: org },
  );
  await Challenge.updateOne(
    { _id: challengeId },
    { $set: { automatedProcessedAt: null, automationStatus: "processing" } },
  );
  await Ledger.updateOne(
    { challengeId },
    { $set: { "metrics.customTime": 18 } },
  );
  await Event.recordChallengeLedgersComplete(challengeId, { enqueue: false });
  await Metric.updateOne(room, { $set: { label: "Edited after completion" } });
  await dispatchNext();
  await workNext();
  const run = await Run.findOne();
  assert.equal(run.definitions[0].label, "Total delivery cost");
  assert.equal(run.rounds.length, 1);
  const deck = await File.findOne({ teachingTool: "debrief" });
  assert.match(await slides(deck.key), /\$18\.00/);
});
