const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const {
  classify,
  dates,
  answerRows,
  scopedDefinitions,
} = require("./challengeActivity.service");
const { lifecycleEvents } = require("./tracking");
const controller = require("./challengeActivity.controller");
const Classroom = require("../classroom/classroom.model");
const Challenge = require("../challenge/challenge.model");

const closed = {
  isPublished: true,
  isClosed: true,
  missingSubmissionPolicy: "SKIP",
  closeSubmissionsAt: "2026-10-20T17:00:00Z",
};
const enrollments = [{ joinedAt: "2026-09-01T00:00:00Z", isRemoved: false }];
const classifyWith = (extra = {}) =>
  classify({ challenge: closed, enrollments, ...extra });
for (const method of [
  "MANUAL",
  "DEFAULTS",
  "FORWARDED_PREVIOUS",
  "AI",
  "AI_FALLBACK",
]) {
  test(`preserves ${method} even when calculation failed`, () => {
    assert.equal(
      classifyWith({
        decision: { generation: { method }, processingStatus: "failed" },
      }).status,
      method,
    );
  });
}
test("missing provenance does not default to manual", () =>
  assert.equal(classifyWith({ decision: {} }).status, "UNKNOWN"));
test("historical skip needs enrollment evidence and no contradictory work", () => {
  assert.equal(classifyWith().inferred, true);
  assert.equal(classifyWith({ enrollments: [] }).status, "MISSING");
  assert.equal(classifyWith({ ledger: {} }).status, "MISSING");
  assert.equal(
    classifyWith({ events: [{ action: "submit", at: "2026-10-19T12:00:00Z" }] })
      .status,
    "MISSING",
  );
  assert.equal(
    classifyWith({
      challenge: { ...closed, missingSubmissionPolicy: "USE_DEFAULTS" },
    }).status,
    "MISSING",
  );
});
test("open and locked challenges are not prematurely called skipped", () => {
  assert.equal(
    classifyWith({ challenge: { ...closed, isClosed: false } }).status,
    "PENDING",
  );
  assert.equal(
    classifyWith({
      challenge: { ...closed, isClosed: false, isLockedForStudents: true },
    }).status,
    "MISSING",
  );
});
test("enrollment boundaries and student work take precedence", () => {
  const late = [{ joinedAt: "2026-10-21T00:00:00Z" }];
  assert.equal(classifyWith({ enrollments: late }).status, "NOT_APPLICABLE");
  assert.equal(
    classifyWith({
      enrollments: late,
      decision: { generation: { method: "DEFAULTS" } },
    }).status,
    "NOT_APPLICABLE",
  );
  assert.equal(
    classifyWith({
      enrollments: late,
      decision: { generation: { method: "MANUAL" } },
    }).status,
    "MANUAL",
  );
  const removed = [
    { ...enrollments[0], isRemoved: true, removedAt: "2026-10-01" },
  ];
  assert.equal(
    classifyWith({ enrollments: removed }).status,
    "MISSING",
    "An unknown opening cannot establish non-overlap",
  );
  assert.equal(
    classifyWith({
      challenge: { ...closed, publishAt: "2026-10-10" },
      enrollments: removed,
    }).status,
    "NOT_APPLICABLE",
  );
  assert.equal(
    classifyWith({
      challenge: { ...closed, publishAt: "2026-09-10" },
      enrollments: removed,
    }).status,
    "MISSING",
    "Overlapping attendance is not outside enrollment",
  );
  assert.equal(
    classifyWith({ enrollments: [{ isRemoved: false }] }).status,
    "MISSING",
  );
  assert.equal(
    classifyWith({ enrollments: [{ ...enrollments[0], isRemoved: true }] })
      .status,
    "MISSING",
  );
});
test("confirmed skips belong to the current closed run and resets invalidate them", () => {
  const challenge = { ...closed, participationRun: { id: "run" } };
  const events = [
    { action: "skipped", runId: "run", at: "2026-10-20T17:01:00Z" },
  ];
  assert.equal(classifyWith({ challenge, events }).status, "SKIPPED");
  assert.equal(classifyWith({ challenge, events }).inferred, false);
  assert.equal(
    classifyWith({
      challenge: { ...challenge, participationRun: { id: "other" } },
      events,
    }).status,
    "MISSING",
  );
  assert.equal(
    classifyWith({
      challenge,
      events: [
        ...events,
        { action: "decisions_reset", at: "2026-10-21T12:00:00Z" },
      ],
    }).status,
    "MISSING",
  );
});
test("scheduled dates never stand in for actual transitions; reopening clears the current close", () => {
  assert.equal(dates(closed).closedAt, null);
  const history = [
    { action: "opened", at: "2026-10-10T09:00:00Z" },
    { action: "submissions_closed", at: "2026-10-12T09:00:00Z" },
    { action: "reopened", at: "2026-10-14T09:00:00Z" },
  ];
  assert.deepEqual(
    dates({ ...closed, isClosed: false, activityHistory: history }),
    {
      openedAt: history[2].at,
      closedAt: null,
      scheduledOpenAt: null,
      scheduledCloseAt: closed.closeSubmissionsAt,
    },
  );
  const next = { isPublished: true, isClosed: false, updatedBy: "instructor" };
  assert.deepEqual(lifecycleEvents(next, next), []);
  assert.equal(
    lifecycleEvents(next, { ...next, isLockedForStudents: true })[0].action,
    "submissions_closed",
  );
  assert.equal(
    lifecycleEvents(
      { ...next, isClosed: true, activityHistory: history },
      next,
    )[0].action,
    "reopened",
  );
});
test("saved zero/false answers and captured defaults survive definition edits", () => {
  const defs = scopedDefinitions(
    [
      { key: "price", label: "Old", appliesTo: "decision", defaultValue: 4 },
      {
        key: "price",
        label: "Current",
        appliesTo: "decision",
        challengeId: "c",
        defaultValue: 8,
      },
    ],
    "c",
  );
  const rows = answerRows(
    { challengeVariableAnswers: { accept: false } },
    { price: 0 },
    defs,
    {
      labels: { "decision:price": "Saved price" },
      defaults: { "decision:price": 2 },
    },
  );
  assert.deepEqual(
    rows.find((r) => r.key === "price"),
    {
      key: "price",
      scope: "decision",
      label: "Saved price",
      value: 0,
      defaultValue: 2,
    },
  );
  assert.equal(rows.find((r) => r.key === "accept").value, false);
});

const oid = () => new mongoose.Types.ObjectId().toString();
const req = () => ({
  query: { classroomId: oid() },
  params: { studentId: oid() },
  organization: { _id: oid() },
  clerkUser: { id: "teacher" },
});
const res = () => ({
  statusCode: 200,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});
test("invalid and unauthorized report requests never load student data", async (t) => {
  let loads = 0;
  t.mock.method(
    require("./challengeActivity.service"),
    "loadReport",
    async () => {
      loads += 1;
    },
  );
  const bad = req();
  bad.query.classroomId = { $ne: null };
  const invalid = res();
  await controller.get(bad, invalid);
  assert.equal(invalid.statusCode, 400);
  t.mock.method(Classroom, "validateAdminAccess", async () => {
    throw Error("Insufficient permissions");
  });
  const denied = res();
  await controller.get(req(), denied);
  assert.equal(denied.statusCode, 403);
  assert.equal(loads, 0);
});
test("view endpoint ignores neither forged identities nor caller timestamps", async () => {
  const request = {
    ...req(),
    user: { _id: oid() },
    params: { challengeId: oid() },
    body: { studentId: oid(), at: new Date() },
  };
  const response = res();
  await controller.view(request, response);
  assert.equal(response.statusCode, 400);
});
test("view tracking is only authorized for visible challenges in the student's classroom", async (t) => {
  const request = {
    ...req(),
    user: { _id: oid() },
    params: { challengeId: oid() },
    body: {},
  };
  const classroomId = oid();
  t.mock.method(Challenge, "findOne", () => ({
    select: () => ({
      lean: async () => ({
        _id: request.params.challengeId,
        classroomId,
        isPublished: true,
      }),
    }),
  }));
  let recorded;
  t.mock.method(Classroom, "validateStudentAccess", async (id) =>
    assert.equal(id, classroomId),
  );
  t.mock.method(
    require("../enrollment/enrollment.model"),
    "exists",
    async () => ({ _id: oid() }),
  );
  t.mock.method(require("./tracking"), "recordView", async (scope) => {
    recorded = scope;
    return {};
  });
  const response = res();
  await controller.view(request, response);
  assert.equal(response.statusCode, 200);
  assert.equal(recorded.userId, request.user._id);
  assert.equal(recorded.organization, request.organization._id);
  t.mock.method(Classroom, "validateStudentAccess", async () => {
    throw Error("Insufficient permissions");
  });
  const denied = res();
  await controller.view(request, denied);
  assert.equal(denied.statusCode, 403);
});
