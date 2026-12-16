const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const {
  setupTestDb,
  teardownTestDb,
  clearCollections,
  mongoose,
} = require("../../test/helpers/db");
const Classroom = require("../classroom/classroom.model");
const Challenge = require("../challenge/challenge.model");
const Enrollment = require("../enrollment/enrollment.model");
const Profile = require("../profile/profile.model");
const Member = require("../members/member.model");
const Decision = require("../decision/decision.model");
const { GradeAdjustment, GradeExclusion } = require("./grading.model");
const service = require("./grading.service");
const { prepareExport } = require("./grading.csv");
const { creationGrading } = require("../../lib/gradingSettings");
const { getUsersRoutes } = require("../../lib/routes");

const id = () => new mongoose.Types.ObjectId();
test.before(async () => {
  await setupTestDb({ replicaSet: true });
  await Promise.all([GradeAdjustment.init(), GradeExclusion.init()]);
});
test.after(teardownTestDb);
test.beforeEach(clearCollections);

async function fixture(count = 2, challengeCount = 2) {
  const organizationId = id(),
    classroomId = id(),
    teacher = id();
  const scope = { organization: organizationId, classroomId };
  const actor = `teacher-${teacher}`;
  await Member.collection.insertOne({
    _id: teacher,
    clerkUserId: actor,
    organizationMemberships: [{ organizationId, role: "org:admin" }],
  });
  await Classroom.collection.insertOne({
    _id: classroomId,
    organization: organizationId,
    ownership: teacher,
    name: "Grading fixture",
    gradingSettings: { defaultChallengePoints: 7.5 },
  });
  const students = Array.from({ length: count }, (_, i) => ({
    _id: id(),
    clerkUserId: `student-${i}`,
    firstName: `Student ${String(i).padStart(4, "0")}`,
    lastName: "Example",
    organizationMemberships: [{ organizationId, role: "org:member" }],
  }));
  await Member.collection.insertMany(students);
  await Enrollment.collection.insertMany(
    students.map((s, i) => ({
      ...scope,
      userId: s._id,
      role: "member",
      isRemoved: false,
      joinedAt: new Date("2020-01-01"),
      studentId: String(i).padStart(6, "0"),
    })),
  );
  const challenges = Array.from({ length: challengeCount }, (_, i) => ({
    ...scope,
    _id: id(),
    title: `Challenge ${i + 1}`,
    week: i + 1,
    isPublished: true,
    submissionDeadlineAt: new Date("2021-01-01"),
    grading: creationGrading(5),
    createdBy: actor,
    updatedBy: actor,
  }));
  await Challenge.collection.insertMany(challenges);
  return {
    organizationId,
    classroomId: String(classroomId),
    actor,
    students,
    challenges,
    classroom: { gradingSettings: { defaultChallengePoints: 7.5 } },
    filters: service.parseFilters(),
  };
}

function target(f, challenge = 0, student = 0) {
  return {
    ...f,
    challengeId: String(f.challenges[challenge]._id),
    userId: String(f.students[student]._id),
  };
}

test("gradebook separates student and store names and scopes store search to the classroom and tenant", async () => {
  const f = await fixture();
  await Profile.collection.insertMany([
    {
      organization: f.organizationId,
      classroomId: new mongoose.Types.ObjectId(f.classroomId),
      userId: f.students[0]._id,
      shopName: "Ada's Market",
    },
    {
      organization: f.organizationId,
      classroomId: id(),
      userId: f.students[0]._id,
      shopName: "Other classroom store",
    },
    {
      organization: id(),
      classroomId: new mongoose.Types.ObjectId(f.classroomId),
      userId: f.students[1]._id,
      shopName: "Other tenant store",
    },
  ]);
  const data = await service.getGradebook(f);
  assert.equal(data.rows[0].name, "Student 0000 Example");
  assert.equal(data.rows[0].storeName, "Ada's Market");
  assert.equal(data.rows[1].storeName, "");
  const matching = await service.getGradebook({
    ...f,
    filters: service.parseFilters({ search: "ADA'S MARKET" }),
  });
  assert.equal(matching.totalStudents, 1);
  assert.equal(matching.rows[0].userId, String(f.students[0]._id));
  const outside = await service.getGradebook({
    ...f,
    filters: service.parseFilters({ search: "Other" }),
  });
  assert.equal(outside.totalStudents, 0);
});

test("batched gradebook reads are tenant-scoped and include students with no profile or decision", async () => {
  const f = await fixture();
  await Decision.collection.insertMany([
    {
      classroomId: new mongoose.Types.ObjectId(f.classroomId),
      organization: f.organizationId,
      challengeId: f.challenges[0]._id,
      userId: f.students[0]._id,
      generation: { method: "MANUAL" },
      studentSubmittedAt: new Date(),
    },
    {
      classroomId: new mongoose.Types.ObjectId(f.classroomId),
      organization: id(),
      challengeId: f.challenges[1]._id,
      userId: f.students[0]._id,
      generation: { method: "MANUAL" },
      studentSubmittedAt: new Date(),
    },
  ]);
  const data = await service.getGradebook(f);
  assert.equal(data.rows.length, 2);
  assert.deepEqual(data.rows[0].totals, {
    earnedPoints: 5,
    possiblePoints: 10,
    percentage: 50,
  });
  assert.equal(data.rows[1].cells[0].status, "MISSING");
  assert.equal(
    (await service.getGradebook({ ...f, organizationId: id() })).rows.length,
    0,
  );
  await assert.rejects(
    service.getGradebook({
      ...f,
      filters: service.parseFilters({ challengeIds: [String(id())] }),
    }),
    /not in this classroom/,
  );
  await Member.deleteOne({ _id: f.students[1]._id });
  const missingIdentity = await service.getGradebook(f);
  assert.equal(missingIdentity.rows.length, 2);
  assert.equal(
    missingIdentity.rows.find((row) => row.userId === String(f.students[1]._id))
      .name,
    "Unnamed student",
  );
});

test("adjustments use atomic revisions, retain history, and do not modify decisions", async () => {
  const f = await fixture();
  const options = target(f);
  const input = {
    mode: "POINTS",
    points: 2.25,
    reason: "Partial credit",
    expectedRevision: 0,
  };
  const writes = await Promise.allSettled([
    service.saveChange(options, input),
    service.saveChange(options, { ...input, points: 3 }),
  ]);
  assert.equal(writes.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    writes.find((r) => r.status === "rejected").reason.statusCode,
    409,
  );
  await service.saveChange(options, {
    mode: "EXCUSED",
    reason: "Approved absence",
    expectedRevision: 1,
  });
  const history = await service.history(options);
  assert.deepEqual(
    history.changes.map((c) => c.revision),
    [2, 1],
  );
  assert.equal(
    (await service.getGradebook(f)).rows[0].cells[0].status,
    "EXCUSED",
  );
  await service.saveChange(options, {
    mode: "AUTOMATIC",
    reason: "Restore rule",
    expectedRevision: 2,
  });
  assert.equal(
    (await service.getGradebook(f)).rows[0].cells[0].effectivePoints,
    0,
  );
  assert.equal(await Decision.countDocuments({}), 0);
  await assert.rejects(
    service.saveChange(options, { ...input, points: 6, expectedRevision: 3 }),
    /maximum/,
  );
  await assert.rejects(
    service.saveChange({ ...options, organizationId: id() }, input),
    (e) => e.statusCode === 404,
  );
  await assert.rejects(
    service.saveChange({ ...options, userId: String(id()) }, input),
    (e) => e.statusCode === 404,
  );
});

test("challenge exclusion is reversible and preserves individual adjustments", async () => {
  const f = await fixture();
  await service.saveChange(target(f), {
    mode: "POINTS",
    points: 4,
    reason: "Credit",
    expectedRevision: 0,
  });
  const options = { ...f, challengeId: String(f.challenges[0]._id) };
  await service.saveChange(
    options,
    { excluded: true, reason: "Cancelled assignment", expectedRevision: 0 },
    "exclusion",
  );
  let data = await service.getGradebook(f);
  assert.equal(data.rows[0].cells[0].status, "EXCLUDED");
  assert.equal(data.rows[0].totals.possiblePoints, 5);
  await service.saveChange(
    options,
    { excluded: false, reason: "Restore assignment", expectedRevision: 1 },
    "exclusion",
  );
  data = await service.getGradebook(f);
  assert.equal(data.rows[0].cells[0].effectivePoints, 4);
  assert.equal((await service.history(options, "exclusion")).changes.length, 2);
});

test("historical challenges remain ungraded and graded metadata is immutable and hidden in ordinary reads", async () => {
  const f = await fixture();
  const scope = {
    classroomId: new mongoose.Types.ObjectId(f.classroomId),
    organization: f.organizationId,
  };
  const old = await Challenge.collection.insertOne({
    ...scope,
    title: "Old",
    week: 3,
    isPublished: true,
    createdBy: f.actor,
    updatedBy: f.actor,
  });
  let doc = await Challenge.findById(old.insertedId);
  doc.description = "Changed description";
  await doc.save();
  assert.equal(
    (await Challenge.collection.findOne({ _id: old.insertedId })).grading,
    undefined,
  );
  doc = await Challenge.findById(f.challenges[0]._id);
  assert.equal(doc.toObject().grading, undefined);
  assert.equal(
    (await Classroom.findById(f.classroomId)).toObject().gradingSettings,
    undefined,
  );
  const authorized = await Classroom.validateAdminAccess(
    f.classroomId,
    f.actor,
    f.organizationId,
  );
  assert.equal(authorized.gradingSettings.defaultChallengePoints, 7.5);
  doc = await Challenge.findById(f.challenges[0]._id).select("+grading");
  doc.grading.pointsPossible = 99;
  await doc.save();
  assert.equal(
    (await Challenge.collection.findOne({ _id: f.challenges[0]._id })).grading
      .pointsPossible,
    5,
  );
  await assert.rejects(
    service.saveChange(
      {
        ...f,
        challengeId: String(old.insertedId),
        userId: String(f.students[0]._id),
      },
      { mode: "POINTS", points: 5, reason: "Old work", expectedRevision: 0 },
    ),
    /ungraded/,
  );
});

test("new creation snapshots the authorized classroom default and permits existing clients", async () => {
  const f = await fixture();
  for (const [input, expected] of [
    [{}, 7.5],
    [{ pointsPossible: 0 }, 0],
    [{ pointsPossible: 12.25 }, 12.25],
  ]) {
    const created = await Challenge.createScenario(
      f.classroomId,
      { title: "New", ...input },
      f.organizationId,
      f.actor,
      { classroom: f.classroom },
    );
    const stored = await Challenge.collection.findOne({ _id: created._id });
    assert.equal(stored.grading.pointsPossible, expected);
    assert.equal(stored.grading.policyVersion, 1);
    assert.ok(stored.grading.includedAt instanceof Date);
  }
  const legacyClient = await Challenge.createScenario(
    f.classroomId,
    { title: "No options" },
    f.organizationId,
    f.actor,
  );
  assert.equal(
    (await Challenge.collection.findOne({ _id: legacyClient._id })).grading
      .pointsPossible,
    5,
  );
});

test("CSV exports all filtered students, independent of page, from the same scoring service", async () => {
  const f = await fixture(3);
  await service.saveChange(target(f, 0, 2), {
    mode: "POINTS",
    points: 5,
    reason: "Credit",
    expectedRevision: 0,
  });
  const options = {
    ...f,
    filters: service.parseFilters({
      limit: 1,
      page: 2,
      sort: "earned",
      direction: "desc",
    }),
  };
  const data = await service.getGradebook(options);
  assert.equal(data.rows.length, 1);
  const wide = await prepareExport(options, "gradebook");
  let csv = "";
  for await (const chunk of wide.chunks) csv += chunk;
  assert.equal(csv.trim().split("\r\n").length, 4);
  assert.match(csv.split("\r\n")[1], new RegExp(String(f.students[2]._id)));
  assert.match(csv, /"5","10","50"/);
  const detailed = await prepareExport(options, "detailed");
  let lines = "";
  for await (const chunk of detailed.chunks) lines += chunk;
  assert.equal(lines.trim().split("\r\n").length, 7);
});

test("removed/re-enrolled students and deleted parents cannot create duplicate or orphan gradebook rows", async () => {
  const f = await fixture();
  const scope = {
    classroomId: new mongoose.Types.ObjectId(f.classroomId),
    organization: f.organizationId,
    userId: f.students[0]._id,
  };
  await Enrollment.updateOne(scope, {
    $set: { isRemoved: true, removedAt: new Date("2022-01-01") },
  });
  assert.equal((await service.getGradebook(f)).rows.length, 1);
  assert.equal(
    (
      await service.getGradebook({
        ...f,
        filters: service.parseFilters({ includeRemoved: true }),
      })
    ).rows.length,
    2,
  );
  await Enrollment.collection.insertOne({
    ...scope,
    role: "member",
    isRemoved: false,
    joinedAt: new Date("2023-01-01"),
  });
  assert.equal((await service.getGradebook(f)).rows.length, 2);
  await service.saveChange(target(f), {
    mode: "POINTS",
    points: 3,
    reason: "Credit",
    expectedRevision: 0,
  });
  await Challenge.collection.deleteOne({ _id: f.challenges[0]._id });
  assert.equal((await service.getGradebook(f)).columns.length, 1);
  await require("./grading.cleanup").cleanup({
    organization: f.organizationId,
    classroomId: f.classroomId,
    challengeId: f.challenges[0]._id,
  });
  assert.equal(
    await GradeAdjustment.countDocuments({ organization: f.organizationId }),
    0,
  );
});

test("grading cleanup failures cannot fail permanent deletion and repair is idempotent", async (t) => {
  const f = await fixture();
  for (let challenge = 0; challenge < 2; challenge++)
    await service.saveChange(target(f, challenge), {
      mode: "POINTS",
      points: 3,
      reason: "Reviewed",
      expectedRevision: 0,
    });
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args));
  const deletion = t.mock.method(GradeAdjustment, "deleteMany", () => ({
    maxTimeMS: async () => {
      throw new Error("Injected grading cleanup failure");
    },
  }));
  const deleted = await Challenge.deleteScenario(f.challenges[0]._id);
  assert.equal(String(deleted._id), String(f.challenges[0]._id));
  await new Promise(setImmediate);
  assert.equal((await service.getGradebook(f)).columns.length, 1);
  const stats = await Classroom.deleteClassroom(
    f.classroomId,
    f.organizationId,
  );
  assert.equal(stats.classroomDeleted, true);
  await new Promise(setImmediate);
  assert.equal(errors.length, 2);
  assert.equal(
    await GradeAdjustment.countDocuments({ organization: f.organizationId }),
    2,
  );
  deletion.mock.restore();
  const scope = { organization: f.organizationId, classroomId: f.classroomId };
  const { cleanup } = require("./grading.cleanup");
  await cleanup(scope);
  await cleanup(scope);
  assert.equal(await GradeAdjustment.countDocuments(scope), 0);
});

test("HTTP routes reject students, scope teachers, support the kill switch, and isolate grading failures", async (t) => {
  const f = await fixture();
  const auth = require("../../middleware/auth");
  t.mock.method(auth, "requireAuth", () => (req, res, next) => {
    if (!req.headers["x-test-user"]) return res.sendStatus(401);
    req.clerkUser = { id: req.headers["x-test-user"] };
    req.organization = { _id: f.organizationId };
    next();
  });
  t.mock.method(
    auth,
    "checkRole",
    () => (req, res, next) =>
      req.headers["x-test-role"] === "teacher" ? next() : res.sendStatus(403),
  );
  delete require.cache[require.resolve("./index")];
  const app = express();
  app.use(express.json());
  app.use("/:classroomId/gradebook", require("./index"));
  const url = `/${f.classroomId}/gradebook`;
  await request(app).get(url).expect(401);
  await request(app).get(url).set("x-test-user", f.actor).expect(403);
  const get = (path = url) =>
    request(app)
      .get(path)
      .set("x-test-user", f.actor)
      .set("x-test-role", "teacher");
  await get().expect(200);
  await get(`/${id()}/gradebook`).expect(404);
  await request(app)
    .put(`${url}/settings`)
    .set("x-test-user", f.actor)
    .set("x-test-role", "teacher")
    .send({ defaultChallengePoints: 9 })
    .expect(200);
  assert.equal(
    (await get(`${url}/settings`)).body.data.defaultChallengePoints,
    9,
  );
  const previous = process.env.GRADEBOOK_ENABLED;
  t.after(() => {
    if (previous === undefined) delete process.env.GRADEBOOK_ENABLED;
    else process.env.GRADEBOOK_ENABLED = previous;
  });
  process.env.GRADEBOOK_ENABLED = "false";
  await get().expect(404);
  assert.ok(
    !getUsersRoutes({ activeClassroom: {}, orgRole: "org:admin" }).some(
      (r) => r?.key === "gradebook",
    ),
  );
  process.env.GRADEBOOK_ENABLED = "true";
  assert.ok(
    getUsersRoutes({ activeClassroom: {}, orgRole: "org:admin" }).some(
      (r) => r?.key === "gradebook",
    ),
  );
  assert.ok(
    !getUsersRoutes({ activeClassroom: {}, orgRole: "org:member" }).some(
      (r) => r?.key === "gradebook",
    ),
  );
  t.mock.method(service, "getGradebook", async () => {
    throw new Error("Simulated grading outage");
  });
  await get().expect(500);
  // Authoring uses only the pure metadata helper; no grading service calls.
  const created = await Challenge.createScenario(
    f.classroomId,
    { title: "Created during outage" },
    f.organizationId,
    f.actor,
  );
  assert.ok(created._id);
  // Real submission writes continue while every grading read is failing.
  const submitted = await Decision.createSubmission(
    f.classroomId,
    f.challenges[0]._id,
    f.students[0]._id,
    {},
    f.organizationId,
    "student",
    { studentSubmission: true },
  );
  assert.ok(submitted.studentSubmittedAt);
  assert.equal(submitted.generation.method, "MANUAL");
  const updated = await Decision.updateSubmission(
    f.classroomId,
    f.challenges[0]._id,
    f.students[0]._id,
    {},
    f.organizationId,
    "student",
  );
  assert.deepEqual(updated.studentSubmittedAt, submitted.studentSubmittedAt);
  assert.ok(updated.studentLastSubmittedAt >= updated.studentSubmittedAt);
  assert.equal(updated.generation.method, "MANUAL");
});

test("1,000 students × 100 challenges use bounded batches for totals and exports", async (t) => {
  const f = await fixture(1000, 100);
  for (let offset = 0; offset < f.students.length; offset += 100) {
    await Decision.collection.insertMany(
      f.students.slice(offset, offset + 100).flatMap((student) =>
        f.challenges.map((challenge, index) => ({
          classroomId: new mongoose.Types.ObjectId(f.classroomId),
          organization: f.organizationId,
          userId: student._id,
          challengeId: challenge._id,
          studentSubmittedAt: index % 2 ? null : new Date(),
          generation: { method: index % 2 ? "DEFAULTS" : "MANUAL" },
        })),
      ),
    );
  }
  let reads = 0;
  const original = Decision.collection.find.bind(Decision.collection);
  t.mock.method(Decision.collection, "find", (...args) => {
    reads++;
    return original(...args);
  });
  const start = performance.now();
  const data = await service.getGradebook({
    ...f,
    filters: service.parseFilters({ sort: "percentage" }),
  });
  assert.equal(data.rows.length, 50);
  assert.equal(data.totalStudents, 1000);
  assert.equal(reads, 11); // Ten ranking batches, then one page.
  assert.equal(data.rows[0].totals.possiblePoints, 500);
  assert.equal(data.rows[0].totals.earnedPoints, 250);
  const result = await prepareExport(f, "gradebook");
  let chunks = 0,
    bytes = 0;
  for await (const chunk of result.chunks) {
    chunks++;
    bytes += Buffer.byteLength(chunk);
  }
  assert.equal(chunks, 1001);
  assert.equal(reads, 21);
  assert.ok(bytes > 100000);
  t.diagnostic(
    `100k cells: page/ranking + full CSV took ${Math.round(performance.now() - start)}ms; ${reads} decision queries, ${bytes} CSV bytes.`,
  );
  const { prepareBlackboard, download } = require("./blackboard");
  const table = [
    [
      "Username",
      "Student ID",
      ...f.challenges.map(
        (_, i) => "Q" + i + " [Total Pts: 5 Score] |" + (1000 + i),
      ),
    ],
    ...f.students.map((_, i) => [
      "user" + i,
      String(i).padStart(6, "0"),
      ...Array(100).fill(""),
    ]),
  ];
  const mapping = f.challenges.map((c, i) => ({
    challengeId: String(c._id),
    column: i + 2,
  }));
  const begin = performance.now();
  const preview = await prepareBlackboard(f, { table, mapping });
  assert.equal(preview.matched, 1000);
  assert.equal(preview.changes.length, 100000);
  const repeated = await prepareBlackboard(f, { table, mapping });
  const csv = download(table, repeated, preview.digest);
  assert.match(csv, /"user0","000000","5","0"/);
  assert.equal(reads, 41);
  t.diagnostic(
    "100k Blackboard cells preview and download took " +
      Math.round(performance.now() - begin) +
      "ms",
  );
});

test("completion filters, teacher counts and both detailed exports agree even without a decision", async () => {
  const f = await fixture(4, 1);
  const challenge = f.challenges[0];
  const scope = {
    classroomId: challenge.classroomId,
    organization: f.organizationId,
  };
  const challengeId = challenge._id;
  const at = new Date("2020-12-01");
  await Challenge.updateOne(
    { _id: challengeId },
    { $set: { isLockedForStudents: true } },
  );
  await Enrollment.updateOne(
    { ...scope, userId: f.students[3]._id },
    { $set: { joinedAt: new Date("2022-01-01") } },
  );
  await Decision.collection.insertMany([
    {
      ...scope,
      challengeId,
      userId: f.students[0]._id,
      studentSubmittedAt: at,
      studentLastSubmittedAt: at,
      generation: { method: "MANUAL" },
    },
    {
      ...scope,
      challengeId,
      userId: f.students[1]._id,
      submittedAt: at,
      generation: { method: "DEFAULTS" },
    },
  ]);
  const { getSubmissions } = require("../decision/decision.controller");
  const search = async (filters = []) => {
    let response;
    await getSubmissions(
      {
        organization: { _id: f.organizationId },
        clerkUser: { id: f.actor },
        body: {
          classroomId: f.classroomId,
          includeRoster: true,
          includeJobs: false,
          filters: [
            {
              field: "challengeId",
              operator: "eq",
              value: String(challengeId),
            },
            ...filters,
          ],
        },
      },
      {
        status(code) {
          assert.equal(code, 200);
          return this;
        },
        json(data) {
          response = data;
        },
      },
    );
    return response;
  };
  const all = await search();
  assert.equal(all.total, 4);
  const missing = await search([
    { field: "completionStatus", operator: "eq", value: "NOT_COMPLETED" },
  ]);
  assert.equal(missing.total, 2);
  assert.equal(missing.data.filter((r) => !r._id && !r.generation).length, 1);
  assert.ok(
    missing.data.every(
      (r) => !r.studentSubmittedAt && r.completionStatus === "NOT_COMPLETED",
    ),
  );
  const stats = await Challenge.getStatsForScenario(challengeId);
  assert.deepEqual(
    [stats.totalEnrolled, stats.submittedCount, stats.missingCount],
    [3, 1, 2],
  );
  const result = await Challenge.processScenarioExport(
    challengeId,
    f.organizationId,
  );
  assert.equal(result.total, 4);
  const detailed = await prepareExport(f, "detailed");
  let grades = "";
  for await (const chunk of detailed.chunks) grades += chunk;
  for (const csv of [grades, result.csv]) {
    assert.match(csv, /"Due Date"/);
    assert.match(
      csv,
      /"Completion Status","Completed by Student","Student Submitted At"/,
    );
    assert.equal(csv.match(/"Not completed","No"/g)?.length, 2);
    assert.match(csv, /"Completed","Yes","2020-12-01T00:00:00.000Z"/);
    assert.match(csv, /"Not applicable","No"/);
  }
  await Decision.deleteMany(scope);
  assert.equal(
    (await Challenge.processScenarioExport(challengeId, f.organizationId))
      .total,
    4,
  );
});

test("the student route records server-owned completion and exposes it before results", async (t) => {
  const f = await fixture(1, 1);
  const challenge = f.challenges[0];
  const student = f.students[0];
  const decisions = require("../decision/decision.controller");
  const challenges = require("../challenge/challenge.controller");
  t.mock.method(
    require("../decision/lib/decisionReceiptService"),
    "afterResponse",
    () => {},
  );
  t.mock.method(
    require("../ai/automationTask.model"),
    "trigger",
    async () => {},
  );
  const app = express();
  app.use(express.json(), (req, res, next) => {
    req.user = student;
    req.clerkUser = { id: student.clerkUserId };
    req.organization = { _id: f.organizationId };
    next();
  });
  app.post("/decision", decisions.submitWeeklyDecisions);
  app.get("/current", challenges.getCurrentScenario);
  app.get("/history", challenges.getStudentScenariosByClassroom);
  const current = () =>
    request(app)
      .get("/current")
      .query({ classroomId: f.classroomId })
      .expect(200);
  await Challenge.updateOne(
    { _id: challenge._id },
    { $set: { isClosed: false } },
  );
  assert.equal(
    (await current()).body.data.submissionStatus.completionStatus,
    "OVERDUE",
  );
  const result = await request(app)
    .post("/decision")
    .send({
      challengeId: challenge._id,
      variables: {},
      studentSubmittedAt: "2000-01-01",
      generation: { method: "DEFAULTS" },
      studentSubmission: false,
    })
    .expect(201);
  const at = result.body.data.studentSubmittedAt;
  assert.ok(new Date(at) > new Date("2020-01-01"));
  assert.equal(result.body.data.studentLastSubmittedAt, at);
  assert.equal(result.body.data.generation.method, "MANUAL");
  const status = (await current()).body.data.submissionStatus;
  assert.equal(status.completionStatus, "COMPLETED");
  assert.equal(status.submittedAt, at);
  const history = await request(app)
    .get("/history")
    .query({ classroomId: f.classroomId })
    .expect(200);
  assert.equal(history.body.data[0].completedByStudent, true);
  assert.equal(history.body.data[0].ledgerEntry, null);
  assert.equal(
    (await service.getGradebook(f)).rows[0].cells[0].effectivePoints,
    5,
  );
});

test("classroom dates sort and filter grade cells, totals and both CSV layouts across DST", async () => {
  const f = await fixture(1, 4);
  f.classroom.automationSettings = { timezone: "America/Chicago" };
  const dates = [
    {
      submissionDeadlineAt: new Date("2021-03-15T04:59Z"),
      closeSubmissionsAt: new Date("2021-03-16T04:59Z"),
    },
    {
      submissionDeadlineAt: null,
      closeSubmissionsAt: new Date("2021-03-14T06:01Z"),
    },
    { submissionDeadlineAt: new Date("2021-03-14T05:59Z") },
    { submissionDeadlineAt: null },
  ];
  for (const [i, fields] of dates.entries()) {
    await Challenge.collection.updateOne(
      { _id: f.challenges[i]._id },
      { $set: fields },
    );
  }
  const options = (query) => ({ ...f, filters: service.parseFilters(query) });
  const book = await service.getGradebook(options({}));
  assert.deepEqual(
    book.columns.map((c) => c.week),
    [3, 2, 1, 4],
  );
  assert.deepEqual(
    book.rows[0].cells.map((c) => c.challengeId),
    book.columns.map((c) => c.id),
  );
  const selected = options({ dueDate: "2021-03-14", dueOrder: "desc" });
  const result = await service.getGradebook(selected);
  assert.deepEqual(
    result.columns.map((c) => c.week),
    [1, 2],
  );
  assert.equal(result.rows[0].totals.possiblePoints, 10);
  assert.deepEqual(
    (await service.getGradebook(options({ dueDate: "none" }))).columns.map(
      (c) => c.week,
    ),
    [4],
  );
  for (const layout of ["gradebook", "detailed"]) {
    let csv = "";
    for await (const part of (await prepareExport(selected, layout)).chunks)
      csv += part;
    assert.ok(csv.indexOf("Challenge 1") < csv.indexOf("Challenge 2"));
    assert.doesNotMatch(csv, /Challenge [34]/);
    assert.match(
      csv,
      layout === "gradebook"
        ? /2021-03-14 — Challenge 1/
        : /"Challenge 1","2021-03-14"/,
    );
  }
  assert.throws(() => service.parseFilters({ dueDate: "2021-02-29" }));
  assert.throws(() => service.parseFilters({ dueOrder: "invalid" }));
});

test("October grades, participation, completion and Blackboard agree without synthesizing timestamps", async () => {
  const f = await fixture(5, 1);
  const c = f.challenges[0],
    scope = { organization: f.organizationId, classroomId: c.classroomId };
  await Challenge.updateOne({ _id: c._id }, { $set: { isClosed: true } });
  c.isClosed = true;
  const rows = [
    { generation: { method: "MANUAL" } },
    {},
    { generation: { method: "DEFAULTS" } },
    {
      generation: { method: "MANUAL" },
      studentSubmittedAt: null,
      studentLastSubmittedAt: null,
    },
  ];
  await Decision.collection.insertMany(
    rows.map((r, i) => ({
      ...scope,
      challengeId: c._id,
      userId: f.students[i]._id,
      submittedAt: new Date("2020-12-31"),
      ...r,
    })),
  );
  const cells = (await service.getGradebook(f)).rows.map((r) => r.cells[0]);
  assert.deepEqual(
    cells.map((x) => x.submissionEvidence),
    ["LEGACY_MANUAL", "LEGACY_UNKNOWN", "AUTOMATED", "UNKNOWN", "NONE"],
  );
  assert.deepEqual(
    cells.map((x) => x.effectivePoints),
    [5, 5, 0, 0, 0],
  );
  assert.ok(cells.every((x) => !x.studentSubmittedAt));
  assert.equal(
    (await require("../decision/completion").participation(c)).submittedCount,
    2,
  );
  const report = await require("../classroom/classroomCompletion").report(f);
  assert.equal(report.totals.completed, 2);
  const audit = await require("./reconciliation").reconcile(f);
  assert.equal(audit.differences.length, 1);
  assert.equal(audit.differences[0].evidence, "UNKNOWN");
  assert.equal(
    await Decision.countDocuments({
      ...scope,
      studentSubmittedAt: { $exists: false },
    }),
    3,
  );
  const { prepareBlackboard, download } = require("./blackboard");
  const mapping = [{ challengeId: String(c._id), column: 2 }];
  const table = [
    [
      "Username",
      "Student ID",
      "Assignment [Total Pts: 5 Score] |1234",
      "Notes",
    ],
    ["alpha", "000000", "0", "a,b"],
    ["beta", "000001", "5", ""],
    ["gamma", "000002", "", ""],
    ["other", "555", "2", ""],
    ["duplicate", "000003", "1", ""],
    ["duplicate", "000004", "2", ""],
  ];
  const preview = await prepareBlackboard(f, { table, mapping });
  assert.equal(preview.matched, 3);
  assert.deepEqual(
    preview.changes.map((x) => x.score),
    [5, 0],
  );
  const csv = download(table, preview, preview.digest);
  assert.match(csv, /"alpha","000000","5","a,b"/);
  assert.match(csv, /"other","555","2",""/);
  assert.match(csv, /"duplicate","000003","1",""/);
  await service.saveChange(target(f), {
    mode: "POINTS",
    points: 2.5,
    reason: "Correction",
    expectedRevision: 0,
  });
  await service.saveChange(target(f, 0, 2), {
    mode: "EXCUSED",
    reason: "Absent",
    expectedRevision: 0,
  });
  const changed = await prepareBlackboard(f, { table, mapping });
  assert.deepEqual(
    changed.changes.map((c) => c.score),
    [2.5],
  );
  assert.throws(() => download(table, changed, preview.digest), {
    statusCode: 409,
  });
  await assert.rejects(
    prepareBlackboard(f, { table, mapping: [...mapping, ...mapping] }),
    /unique/,
  );
  await assert.rejects(
    prepareBlackboard(f, { table, mapping: [{ ...mapping[0], column: 0 }] }),
    /unique/,
  );
});

test("24-challenge semester connects roster identities, saved versions, grading and Blackboard", async () => {
  const f = await fixture(2, 24);
  const classroom = await Classroom.findById(f.classroomId);
  const { run } = require("../licensing/rosterReview");
  const { history } = require("../studentActivity/submissions");
  const { prepareBlackboard, download } = require("./blackboard");
  const input = {
    rows: [{ email: "a@uark.edu" }, { email: "b@uark.edu" }],
    blackboard: [
      { lmsUsername: "a", studentId: "000000" },
      { lmsUsername: "b", studentId: "000001" },
    ],
  };
  const preview = await run(classroom, f.actor, input, true);
  await run(classroom, f.actor, { ...input, digest: preview.digest }, false);
  assert.equal(
    (await run(classroom, f.actor, input, true)).counts.unchanged,
    2,
  );
  const student = f.students[0];
  for (const challenge of f.challenges) {
    await Decision.createSubmission(
      f.classroomId,
      challenge._id,
      student._id,
      {},
      f.organizationId,
      student.clerkUserId,
      { studentSubmission: true },
    );
    await Decision.createSubmission(
      f.classroomId,
      challenge._id,
      f.students[1]._id,
      {},
      f.organizationId,
      "system",
      { generation: { method: "DEFAULTS" } },
    );
  }
  const first = f.challenges[0];
  await Decision.updateSubmission(
    f.classroomId,
    first._id,
    student._id,
    {},
    f.organizationId,
    student.clerkUserId,
  );
  await service.saveChange(target(f), {
    mode: "POINTS",
    points: 3.5,
    reason: "Instructor correction",
    expectedRevision: 0,
  });
  await service.saveChange(target(f, 1, 1), {
    mode: "EXCUSED",
    reason: "Excused absence",
    expectedRevision: 0,
  });
  await service.saveChange(
    { ...f, challengeId: String(f.challenges[2]._id) },
    { excluded: true, reason: "Optional practice", expectedRevision: 0 },
    "exclusion",
  );
  const mine = await history({ ...f, studentId: student._id }, false);
  assert.equal(mine.entries.length, 25);
  assert.ok(mine.entries.every((e) => e.answers && !e.actor && !e.reason));
  const evidence = await history(
    { ...f, studentId: student._id, challengeId: first._id },
    true,
  );
  assert.ok(
    evidence.entries.some(
      (e) => e.actor === student.clerkUserId && e.action === "update",
    ),
  );
  assert.ok(
    evidence.entries.some(
      (e) => e.points === 3.5 && e.reason === "Instructor correction",
    ),
  );
  const mapping = f.challenges.map((c, i) => ({
    challengeId: String(c._id),
    column: i + 1,
  }));
  const table = [
    [
      "Username",
      ...f.challenges.map(
        (c, i) => c.title + " [Total Pts: 5 Score] |" + (10 + i),
      ),
    ],
    ["b", ...Array(24).fill("2")],
    ["a", ...Array(24).fill("2")],
  ];
  const review = await prepareBlackboard(f, { table, mapping });
  assert.equal(review.matched, 2);
  assert.equal(review.changes.length, 45);
  const csv = download(table, review, review.digest);
  assert.match(csv, /"a","3.5","5","2","5"/);
  assert.match(csv, /"b","0","2","2","0"/);
});
