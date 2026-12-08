const test = require("node:test");
const assert = require("node:assert/strict");
const {
  setupTestDb,
  teardownTestDb,
  mongoose,
} = require("../../test/helpers/db");
const Classroom = require("./classroom.model");
const Member = require("../members/member.model");
const Enrollment = require("../enrollment/enrollment.model");
const Challenge = require("../challenge/challenge.model");
const Decision = require("../decision/decision.model");
const { report, getCompletion } = require("./classroomCompletion");
const { participation } = require("../decision/completion");
const id = () => new mongoose.Types.ObjectId();

test("a single miss appears in the class, student and challenge counts without requiring a decision or grade", async (t) => {
  await setupTestDb();
  t.after(teardownTestDb);
  const classroomId = id(),
    organizationId = id(),
    now = new Date("2027-02-15");
  const scope = { classroomId, organization: organizationId };
  const members = ["Lee", "Lin", "Cole", "Young", "Removed"].map(
    (lastName, i) => ({
      _id: id(),
      firstName: "Student",
      lastName,
      clerkUserId: "s" + i,
    }),
  );
  await Member.collection.insertMany(members);
  await Enrollment.collection.insertMany(
    members.map((m, i) => ({
      ...scope,
      role: "member",
      isRemoved: i === 4,
      userId: m._id,
      studentId: "00" + i,
      joinedAt: new Date(i === 3 ? "2027-02-12" : "2027-01-01"),
    })),
  );
  const closed = {
    ...scope,
    _id: id(),
    title: "Inventory",
    week: 1,
    isPublished: true,
    isLockedForStudents: true,
    submissionDeadlineAt: new Date("2027-02-10"),
  };
  const open = {
    ...scope,
    _id: id(),
    title: "Demand",
    week: 2,
    isPublished: true,
    submissionDeadlineAt: new Date("2027-02-14"),
  };
  await Challenge.collection.insertMany([
    closed,
    open,
    { ...open, _id: id(), week: 0 },
    { ...open, _id: id(), isPublished: false },
    { ...open, _id: id(), publishAt: new Date("2027-03-01") },
    { ...open, _id: id(), organization: id() },
    { ...open, _id: id(), classroomId: id() },
  ]);
  await Decision.collection.insertMany([
    {
      ...scope,
      userId: members[0]._id,
      challengeId: closed._id,
      studentSubmittedAt: now,
    },
    {
      ...scope,
      userId: members[1]._id,
      challengeId: closed._id,
      generation: { method: "DEFAULTS" },
      submittedAt: now,
    },
    {
      ...scope,
      userId: members[2]._id,
      challengeId: closed._id,
      organization: id(),
      studentSubmittedAt: now,
    },
    {
      ...scope,
      userId: members[1]._id,
      challengeId: open._id,
      studentSubmittedAt: now,
    },
  ]);
  const args = { classroomId, organizationId, now };
  const summary = await report(args);
  const data = await report({ ...args, details: true });
  assert.deepEqual(summary.totals, data.totals);
  assert.deepEqual(data.totals, {
    completed: 2,
    missed: 2,
    outstanding: 3,
    studentsMissing: 2,
  });
  assert.equal(summary.students[0].name, undefined);
  assert.equal(summary.students[0].statuses, undefined);
  assert.deepEqual(
    data.challenges.map((c) => c.title),
    ["Demand", "Inventory"],
  );
  assert.deepEqual(data.challenges.map(c=>c.dueAt),[new Date("2027-02-14"),new Date("2027-02-10")]);
  assert.equal(data.students.length, 4);
  const statuses = members
    .slice(0, 4)
    .map((m) => data.students.find((s) => s.id === String(m._id)).statuses);
  assert.deepEqual(statuses, [
    ["OVERDUE", "COMPLETED"],
    ["COMPLETED", "NOT_COMPLETED"],
    ["OVERDUE", "NOT_COMPLETED"],
    ["OVERDUE", "NOT_APPLICABLE"],
  ]);
  const counts = await participation(closed);
  assert.equal(counts.missingCount, data.challenges[1].missed);
  assert.equal(counts.submittedCount, data.challenges[1].completed);
  await Challenge.updateOne(
    { _id: closed._id },
    { $set: { isLockedForStudents: false } },
  );
  assert.equal((await report(args)).totals.missed, 0);
});

test("classroom access is checked before loading student names", async (t) => {
  t.mock.method(Classroom, "validateAdminAccess", async () => {
    throw Error("Insufficient permissions");
  });
  t.mock.method(Enrollment, "find", () => assert.fail("must not load roster"));
  const res = {
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
    },
  };
  await getCompletion(
    {
      params: { classroomId: String(id()) },
      organization: { _id: id() },
      clerkUser: { id: "other" },
      query: { details: "true" },
    },
    res,
  );
  assert.equal(res.code, 403);
});
