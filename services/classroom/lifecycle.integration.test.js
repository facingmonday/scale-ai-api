const test = require("node:test");
const assert = require("node:assert/strict");
const {
  setupTestDb,
  teardownTestDb,
  clearCollections,
  mongoose,
} = require("../../test/helpers/db");
const Classroom = require("./classroom.model");
const Challenge = require("../challenge/challenge.model");
const lifecycle = require("./lifecycle");
const access = require("./learnerAccess");
const windowPolicy = require("../licensing/enrollmentWindow");
const Allowance = require("../licensing/classroomAllowance.model");
const SeatClaim = require("../licensing/seatClaim.model");
const Roster = require("../licensing/rosterSeat.model");
const Enrollment = require("../enrollment/enrollment.model");
const File = require("../files/files.model");
const vault = require("../files/access");
const { applyClerkSeatGrant } = require("../licensing/seatCredit.service");

const id = () => new mongoose.Types.ObjectId();
const organization = id(),
  owner = id(),
  actor = "teacher";
const common = { organization, createdBy: actor, updatedBy: actor };
const make = (name = "Training") =>
  new Classroom({ ...common, name, ownership: owner });
const room = async () => {
  const doc = make();
  await doc.saveWithReservation();
  return doc;
};
const exercise = (doc, extra = {}) =>
  Challenge.create({
    ...common,
    classroomId: doc._id,
    title: "Round one",
    week: 1,
    publishMode: "MANUAL",
    ...extra,
  });
const capacity = () => Allowance.capacity(organization);
const advance = async (doc, args, now = new Date()) =>
  lifecycle.change(await Classroom.findById(doc._id), args, actor, now);
const earlier = (ms) => new Date(Date.now() - ms);
const later = (ms) => new Date(Date.now() + ms);

test.before(async () => {
  await setupTestDb({ replicaSet: true });
  await Promise.all(
    [Classroom, Challenge, SeatClaim, Allowance, Roster, File, Enrollment].map(
      (Model) => Model.init(),
    ),
  );
});
test.beforeEach(clearCollections);
test.after(teardownTestDb);

test("date only includes the full local day, honors DST and rejects ambiguous or invalid times", () => {
  const zone = "America/Chicago",
    base = new Date("2026-01-01");
  assert.equal(
    lifecycle.parseCutoff("2026-03-08", "", zone, base).toISOString(),
    "2026-03-09T05:00:00.000Z",
  );
  assert.equal(
    lifecycle.parseCutoff("2026-12-17", "16:00", zone, base).toISOString(),
    "2026-12-17T22:00:00.000Z",
  );
  for (const [date, time] of [
    ["2026-03-08", "02:30"],
    ["2026-11-01", "01:30"],
    ["2025-01-01", "12:00"],
    ["2026-02-30", "11:59"],
  ]) {
    assert.throws(() => lifecycle.parseCutoff(date, time, zone, base), {
      code: "INVALID_CUTOFF",
    });
  }
});

test("new reservations compete for one slot, grants are idempotent, previous classes are grandfathered", async () => {
  const previous = make("Previous semester");
  await previous.save();
  const start = await capacity();
  assert.equal(start.available, start.limit);
  await Promise.all(Array.from({ length: start.limit - 1 }, () => room()));
  const attempts = await Promise.allSettled([room(), room()]);
  assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    attempts.find((r) => r.status === "rejected").reason.code,
    "CLASSROOM_LIMIT_REACHED",
  );
  assert.equal((await capacity()).available, 0);
  const grant = {
    organizationId: organization,
    privateMetadata: {
      classroomGrant: { id: "purchase-42", quantity: 2, reason: "Spring" },
    },
  };
  await Promise.all([applyClerkSeatGrant(grant), applyClerkSeatGrant(grant)]);
  assert.equal((await capacity()).available, 2);
  await Classroom.deleteClassroom(previous._id, organization);
  assert.equal((await capacity()).available, 2);
  await Classroom.deleteClassroom(
    attempts.find((r) => r.status === "fulfilled").value._id,
    organization,
  );
  assert.equal((await capacity()).available, 3);
});

test("first real publication consumes exactly one allocation even after unpublish, reopen and deletion", async () => {
  const doc = await room();
  assert.equal((await capacity()).reserved, 1);
  await advance(doc, { action: "enrollment", enrollmentDays: 30 });
  const challenge = await exercise(doc);
  await challenge.publish(actor);
  const first = await Classroom.findById(doc._id);
  assert.ok(first.firstChallengeOpenedAt && first.enrollmentEndsAt);
  assert.equal((await capacity()).used, 1);
  assert.equal((await capacity()).reserved, 0);
  await assert.rejects(
    advance(doc, { action: "enrollment", enrollmentDays: 3 }),
    { code: "INVALID_TRANSITION" },
  );
  await challenge.unpublish(actor);
  await challenge.publish(actor);
  await advance(doc, { action: "close", confirm: true });
  await advance(doc, { action: "reopen" });
  const returned = await Classroom.findById(doc._id);
  assert.deepEqual(returned.enrollmentEndsAt, first.enrollmentEndsAt);
  await windowPolicy.check(returned, { _id: id() });
  await Classroom.deleteClassroom(doc._id, organization);
  assert.equal((await capacity()).used, 1);
});

test("failed publication rolls back the enrollment clock and reservation", async (t) => {
  const doc = await room();
  const challenge = await exercise(doc);
  t.mock.method(challenge, "save", async () => {
    throw new Error("Write interrupted");
  });
  await assert.rejects(challenge.publish(actor), /Write interrupted/);
  assert.equal((await capacity()).reserved, 1);
  assert.equal((await capacity()).used, 0);
  assert.ok(!(await Classroom.findById(doc._id)).firstChallengeOpenedAt);
});

test("reschedule, cancel, warn on conflicts, block submissions at cutoff and preserve both seat types", async () => {
  const doc = await room();
  const now = new Date("2026-09-01T13:00:00Z");
  const scheduled = await advance(
    doc,
    { action: "schedule", date: "2026-09-02", time: "16:00" },
    now,
  );
  assert.equal(scheduled.status, "scheduled");
  await assert.rejects(advance(doc, { action: "cancel", revision: 0 }, now), {
    code: "STALE_CLASSROOM",
  });
  await advance(doc, { action: "cancel", revision: scheduled.revision }, now);
  const challenge = await exercise(doc, {
    publishAt: new Date("2026-09-04T12:00:00Z"),
    publishMode: "SCHEDULED",
  });
  await assert.rejects(
    advance(doc, { action: "schedule", date: "2026-09-02" }, now),
    { code: "CLOSURE_CONFLICT" },
  );
  const change = await advance(
    doc,
    { action: "schedule", date: "2026-09-02", confirm: true },
    now,
  );
  const scheduledDoc = await Classroom.findById(doc._id);
  assert.equal(
    lifecycle.closed(scheduledDoc, new Date(+change.closesAt - 1)),
    false,
  );
  assert.equal(lifecycle.closed(scheduledDoc, change.closesAt), true);
  assert.throws(() => lifecycle.warnSchedule(scheduledDoc, challenge), {
    code: "SCHEDULE_CONFLICT",
  });
  assert.doesNotThrow(() =>
    lifecycle.warnSchedule(
      scheduledDoc,
      challenge,
      change.closesAt.toISOString(),
    ),
  );
  const other = await room();
  for (const source of ["teacher_assigned", "stripe_student"]) {
    const userId = id();
    await Enrollment.create({
      ...common,
      classroomId: other._id,
      userId,
      role: "member",
    });
    await SeatClaim.create({
      ...common,
      classroomId: other._id,
      userId,
      source,
    });
  }
  await advance(other, { action: "close" });
  await assert.rejects(
    access.assertParticipation(other._id, organization, null),
    { code: "CLASSROOM_CLOSED" },
  );
  const readOnly = await Classroom.findById(other._id);
  assert.equal(access.deny(readOnly, { method: "GET" }, {}), false);
  await advance(other, { action: "access", access: "none" });
  const restricted = await Classroom.findById(other._id);
  assert.equal(access.list([restricted], false).length, 0);
  assert.equal(access.list([restricted], true).length, 1);
  assert.equal(await SeatClaim.countDocuments({ status: "active" }), 2);
  assert.equal(await Enrollment.countDocuments({ isRemoved: false }), 2);
  await advance(other, { action: "access", access: "read_only" });
  assert.equal((await capacity()).reserved, 2);
});

test("a delayed worker skips missed events even after reopen and opens only a future challenge", async () => {
  const doc = await room();
  const past = await exercise(doc, {
    publishMode: "SCHEDULED",
    publishAt: earlier(80000),
  });
  const future = await exercise(doc, {
    week: 2,
    publishMode: "SCHEDULED",
    publishAt: later(60000),
  });
  await advance(doc, { action: "close", confirm: true }, earlier(120000));
  await advance(doc, { action: "reopen" }, earlier(10000));
  const history = await Classroom.findById(doc._id).select("+closureHistory");
  assert.equal(lifecycle.missed(history, past.publishAt), true);
  assert.equal(lifecycle.missed(history, future.publishAt), false);
  const results = await Challenge.publishDueScenarios(later(70000));
  assert.deepEqual(
    results.map((r) => r.status),
    ["skipped", "published"],
  );
  assert.equal((await Challenge.findById(past._id)).isPublished, false);
  assert.equal((await Challenge.findById(future._id)).isPublished, true);
  assert.equal((await capacity()).used, 1);
});

test("after the deadline only a reserved identity or a timely payment can enter an open class", async () => {
  const doc = await room();
  const member = { _id: id(), email: "existing@example.test" };
  const end = earlier(3600000);
  const seat = await Roster.create({
    ...common,
    classroomId: doc._id,
    email: member.email,
    createdDate: earlier(7200000),
  });
  doc.enrollmentEndsAt = end;
  await doc.save();
  assert.ok(seat.createdDate < end);
  await windowPolicy.check(doc, member);
  await assert.rejects(
    windowPolicy.check(doc, { ...member, email: "other@example.test" }),
    { code: "ENROLLMENT_ENDED" },
  );
  assert.throws(
    () => windowPolicy.roster(doc, [{ email: "new@example.test" }]),
    { code: "ENROLLMENT_ENDED" },
  );
  const start = new Date(+end - 1),
    paid = new Date(+end + 900000);
  assert.equal(windowPolicy.timelyPayment(doc, start, paid), true);
  assert.equal(windowPolicy.timelyPayment(doc, end, paid), false);
  assert.equal(
    windowPolicy.timelyPayment(doc, start, new Date(+paid + 1)),
    false,
  );
  const payer = { _id: id(), email: "payer@example.test" };
  await SeatClaim.create({
    ...common,
    classroomId: doc._id,
    userId: payer._id,
    source: "stripe_student",
    metadata: { paidClassroomId: doc._id, startedAt: start, paidAt: paid },
  });
  await windowPolicy.check(doc, payer, { allowPayment: true });
  doc.closesAt = earlier(5000);
  await assert.rejects(windowPolicy.check(doc, member), {
    code: "CLASSROOM_CLOSED",
  });
  assert.equal(
    await windowPolicy.paymentAllowed(doc, payer, start, paid),
    false,
  );
});

test("the payment event time determines eligibility and a late purchase remains a reusable pass", async (t) => {
  const Member = require("../members/member.model");
  const {
    handleStripeWebhookEvent,
  } = require("../stripe/stripe.webhook.service");
  const doc = await room();
  const end = Math.floor(Date.now() / 1000) - 3600;
  doc.enrollmentEndsAt = new Date(end * 1000);
  await doc.save();
  const student = async () =>
    Member.create({ clerkUserId: "sim_" + id(), createdAt: new Date() });
  const checkout = (member, seconds) => ({
    type: "checkout.session.completed",
    created: end + seconds,
    data: {
      object: {
        id: "cs_lifecycle_" + member._id,
        payment_status: "paid",
        created: end - 120,
        metadata: {
          type: "student_seat",
          organizationId: String(organization),
          purchaserUserId: String(member._id),
          classroomId: String(doc._id),
          checkoutStartedAt: new Date((end - 120) * 1000).toISOString(),
        },
      },
    },
  });
  const eligible = await student();
  const event = checkout(eligible, 900);
  const paid = await handleStripeWebhookEvent(event);
  assert.equal(paid.claim.status, "active");
  assert.equal(+paid.claim.metadata.paidAt, event.created * 1000);
  await windowPolicy.check(doc, eligible, { allowPayment: true });
  const late = await student();
  const lateEvent = checkout(late, 901);
  const held = await handleStripeWebhookEvent(lateEvent);
  assert.equal(held.claim.status, "held");
  await assert.rejects(windowPolicy.check(doc, late, { allowPayment: true }), {
    code: "ENROLLMENT_ENDED",
  });
  assert.equal(
    (await SeatClaim.findHeldStudentClaim(organization, late._id)).id,
    held.claim.id,
  );
  const reserved = await student();
  const email = "reserved@example.test";
  t.mock.method(Member.prototype, "getEmailFromClerk", async function () {
    return this.id === reserved.id ? email : "";
  });
  await Roster.create({
    ...common,
    classroomId: doc._id,
    email,
    createdDate: earlier(7200000),
  });
  await windowPolicy.check(doc, reserved);
  assert.equal(
    (await handleStripeWebhookEvent(checkout(reserved, 1200))).claim.status,
    "active",
  );
  await advance(doc, { action: "close" });
  assert.equal((await handleStripeWebhookEvent(event)).duplicate, true);
  const closedPayment = await handleStripeWebhookEvent(
    checkout(await student(), 30),
  );
  assert.equal(closedPayment.claim.status, "held");
  assert.equal(await SeatClaim.countDocuments(), 4);
});

test("the challenge link requires its own enrollment, and closure blocks submissions and missed reminders", async () => {
  const doc = await room();
  const challenge = await exercise(doc);
  await challenge.publish(actor);
  const userId = id();
  const request = async (method) => {
    const req = {
      params: { challengeId: challenge._id },
      body: { classroomId: id() },
      organization: { _id: organization },
      user: { _id: userId },
      method,
    };
    let status;
    const res = {
      status(n) {
        status = n;
        return this;
      },
      json() {},
      set() {},
    };
    await access.guard("challenge")(req, res, (e) => {
      if (e) throw e;
      status = 200;
    });
    return status;
  };
  assert.equal(await request("GET"), 403);
  await Enrollment.create({
    ...common,
    classroomId: doc._id,
    userId,
    role: "member",
  });
  assert.equal(await request("POST"), 200);
  const Decision = require("../decision/decision.model");
  const submit = (method, user) =>
    Decision[method](
      doc._id,
      challenge._id,
      user,
      {},
      organization,
      "student",
      { studentSubmission: true },
    );
  const saved = await submit("createSubmission", userId);
  const Run = require("../challenge/challengeEmail.model");
  const reminder = await Run.create({
    ...common,
    challengeId: challenge._id,
    kind: "scheduled",
    audience: "all",
    requestKey: "one",
    sendAt: earlier(50000),
    timezone: "America/Chicago",
    status: "scheduled",
  });
  await advance(doc, { action: "close", confirm: true }, earlier(60000));
  assert.equal(await request("POST"), 403);
  assert.equal(await request("GET"), 200);
  await assert.rejects(submit("updateSubmission", userId), {
    code: "CLASSROOM_CLOSED",
  });
  await assert.rejects(submit("createSubmission", id()), {
    code: "CLASSROOM_CLOSED",
  });
  assert.equal((await Decision.findById(saved._id)).id, String(saved._id));
  await advance(doc, { action: "access", access: "none" });
  assert.equal(await request("GET"), 403);
  await advance(doc, { action: "reopen" });
  await require("../challenge/lib/challengeEmailService").dispatch(
    reminder._id,
  );
  const skipped = await Run.findById(reminder._id);
  assert.equal(skipped.status, "skipped");
  assert.match(skipped.error, /reminder missed/);
  assert.equal(await request("POST"), 200);
});

test("only managers in the classroom organization can change lifecycle settings", async () => {
  const Member = require("../members/member.model");
  const controller = require("./classroom.controller");
  const doc = await room();
  for (const [id, role, organizationId, expected] of [
    ["sim_other", "org:admin", new mongoose.Types.ObjectId(), 403],
    ["sim_student", "org:member", organization, 403],
    ["sim_teacher", "org:admin", organization, 200],
  ]) {
    await Member.create({
      clerkUserId: id,
      createdAt: new Date(),
      organizationMemberships: [
        { id, role, organizationId, createdAt: new Date() },
      ],
    });
    const req = {
      method: "PUT",
      params: { classroomId: doc._id },
      clerkUser: { id },
      organization: { _id: organization },
      body: { action: "close", access: "none" },
    };
    const res = {
      code: 200,
      status(n) {
        this.code = n;
        return this;
      },
      set() {
        return this;
      },
      json(body) {
        this.body = body;
      },
    };
    await controller.lifecycle(req, res);
    assert.equal(res.code, expected, res.body.error);
    assert.equal(
      lifecycle.hidden(await Classroom.findById(doc._id)),
      expected === 200,
    );
  }
});

test("a saved Vault download follows current access and preserves an independent copy", async (t) => {
  const { Readable, PassThrough } = require("node:stream");
  const { once } = require("node:events");
  const storage = require("../../lib/spaces");
  const read = t.mock.method(storage, "readVaultFile", () =>
    Readable.from(["Training handbook"]),
  );
  const { requireActiveClassroom } = require("../../middleware/auth");
  const { download } = require("../files/files.controller");
  const first = await room(),
    second = await room();
  const learner = id();
  const files = [];
  for (const doc of [first, second]) {
    await Enrollment.create({
      ...common,
      classroomId: doc._id,
      userId: learner,
      role: "member",
    });
    files.push(
      await File.create({
        ...common,
        classroomId: doc._id,
        visibility: "everyone",
        key: "handbook.pdf",
      }),
    );
  }
  async function request(doc, file) {
    const req = {
      method: "GET",
      headers: { "x-classroom": String(doc._id) },
      user: { _id: learner },
      clerkUser: { id: "sim_student" },
      organization: { _id: organization },
      params: { id: file.id },
    };
    const res = new PassThrough();
    let status = 200,
      body = "",
      authorized = false;
    res.status = (n) => {
      status = n;
      return res;
    };
    res.json = () => res.end();
    res.attachment = () => res;
    res.set = (headers) =>
      assert.equal(headers["Cache-Control"], "private, no-store");
    res.on("data", (chunk) => {
      body += chunk;
    });
    const done = once(res, "finish");
    await requireActiveClassroom()(req, res, () => {
      authorized = true;
    });
    if (authorized)
      await download(req, res, (err) => {
        throw err;
      });
    await done;
    if (status === 200) assert.equal(body, "Training handbook");
    return status;
  }
  assert.equal(await request(first, files[0]), 200);
  await advance(first, { action: "close" });
  assert.equal(await request(first, files[0]), 200);
  await advance(first, { action: "access", access: "none" });
  assert.equal(await request(first, files[0]), 403);
  assert.equal(await request(second, files[0]), 404);
  assert.equal(await request(second, files[1]), 200);
  await advance(first, { action: "access", access: "read_only" });
  assert.equal(await request(first, files[0]), 200);
  assert.equal(read.mock.callCount(), 4);
});

test("both report routes hide external links and enforce access changes for an enrolled learner", async () => {
  const express = require("express");
  const request = require("supertest");
  const { requireActiveClassroom } = require("../../middleware/auth");
  const files = require("../files/files.controller");
  const reports = require("../ai/ai.controller");
  require("../tags/tags.model");
  require("../folders/folders.model");
  const doc = await room();
  const userId = id();
  await Enrollment.create({
    ...common,
    classroomId: doc._id,
    userId,
    role: "member",
  });
  const report = {
    ...common,
    classroomId: doc._id,
    type: "report",
    reportType: "CUSTOM_TASK_OUTPUT",
    payload: {
      slideOutline: [{ title: "Review slide" }],
      gamma: {
        gammaUrl: "https://external.invalid/slide",
        exportUrl: "https://external.invalid/download",
      },
    },
  };
  await File.create({ ...report, visibility: "student", userId });
  await File.create({ ...report, visibility: "student", userId: id() });
  await File.create({ ...report, visibility: "teachers" });
  const app = express();
  app.use((req, res, next) => {
    req.user = { _id: userId };
    req.clerkUser = { id: "sim_student" };
    req.organization = { _id: organization };
    next();
  });
  app.get("/files", requireActiveClassroom(), files.get);
  app.get("/ai/reports", requireActiveClassroom(), reports.getClassroomReports);
  await advance(doc, { action: "close" });
  for (const setting of ["read_only", "none", "read_only"]) {
    await advance(doc, { action: "access", access: setting });
    for (const path of ["/files", "/ai/reports"]) {
      const response = await request(app).get(path).set("x-classroom", doc.id);
      assert.doesNotMatch(response.text, /external\.invalid/);
      if (setting === "none") {
        assert.equal(response.status, 403);
        assert.doesNotMatch(response.text, /Review slide/);
      } else {
        assert.equal(response.status, 200);
        assert.match(response.headers["cache-control"], /no-store/);
        const items = response.body.reports || response.body.data;
        assert.equal(items.length, 1);
        assert.equal(items[0].payload.slideOutline[0].title, "Review slide");
      }
    }
  }
});

test("Vault listings honor file visibility, strip raw links and preserve copies", async () => {
  const doc = await room();
  const userId = id();
  const req = {
    organization: { _id: organization },
    activeClassroom: doc,
    user: { _id: userId },
    clerkUser: { id: "student" },
    classroomRole: "member",
  };
  const shared = {
    ...common,
    key: "shared-object",
    url: "old-public-url",
    payload: { gamma: { exportUrl: "external" } },
  };
  const first = await File.create({
    ...shared,
    classroomId: doc._id,
    visibility: "student",
    userId,
  });
  await File.create({ ...shared, classroomId: id(), visibility: "everyone" });
  await File.create({
    ...common,
    classroomId: doc._id,
    visibility: "teachers",
  });
  await File.create({ ...common, classroomId: null, visibility: "everyone" });
  assert.equal(await File.countDocuments(vault.visible(req)), 2);
  const item = vault.present(first);
  assert.ok(item.downloadable && !item.url && !item.key && !item.payload.gamma);
  await vault.remove(first);
  assert.equal(await File.countDocuments({ key: shared.key }), 1);
});
