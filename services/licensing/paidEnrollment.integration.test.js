const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const {
  setupTestDb,
  teardownTestDb,
  clearCollections,
} = require("../../test/helpers/db");
const {
  createOrganization,
  createMember,
  createClassroom,
} = require("../../test/helpers/factories");
const Member = require("../members/member.model");
const Classroom = require("../classroom/classroom.model");
const Enrollment = require("../enrollment/enrollment.model");
const Roster = require("./rosterSeat.model");
const Seat = require("./seatClaim.model");
const Pool = require("./seatPool.model");
const Record = require("./stripeCheckoutRecord.model");
const service = require("../stripe/stripe.service");
const {
  handleStripeWebhookEvent,
} = require("../stripe/stripe.webhook.service");
const controller = require("./licensing.controller");
const paid = require("./paidEnrollment");
const sessions = new Map();
const config = {
  STRIPE_SECRET_KEY: "sk_test_enrollment",
  STRIPE_SEAT_PRICE_ID: "price_test",
  SCALE_APP_HOST: "https://example.test",
};
const original = {};
before(async () => {
  for (const [key, v] of Object.entries(config)) {
    original[key] = process.env[key];
    process.env[key] = v;
  }
  await setupTestDb({ replicaSet: true });
  await Promise.all(
    [Enrollment, Seat, Record, Pool, Roster].map((m) => m.init()),
  );
});
after(async () => {
  await teardownTestDb();
  for (const [k, v] of Object.entries(original)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
beforeEach(async (t) => {
  await clearCollections();
  sessions.clear();
  t.mock.method(Member, "getExistingClerkOrgMembership", async () => null);
  t.mock.method(Member, "getOrCreateClerkOrgMembership", async (org) => ({
    role: "org:member",
    organization: { id: org },
    id: "mem",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }));
  const api = service.getStripeClient().checkout.sessions;
  t.mock.method(api, "create", async (data) => {
    const id = "cs_test_" + randomUUID();
    const entry = {
      id,
      metadata: data.metadata,
      url: "https://checkout.stripe.test/" + id,
      status: "open",
      payment_status: "unpaid",
    };
    sessions.set(id, entry);
    return entry;
  });
  t.mock.method(api, "retrieve", async (id) => sessions.get(id));
});
const response = { json: (v) => v.data };
const raise = (e) => {
  throw e;
};
const deliver = async (session) =>
  handleStripeWebhookEvent({
    type: "checkout.session.completed",
    created: Math.floor(Date.now() / 1000),
    data: { object: session },
  });
function settle(session) {
  Object.assign(session, { status: "complete", payment_status: "paid" });
  return session;
}
async function classroom(mode = "student", route = "link") {
  const org = await createOrganization({ fundingMode: mode });
  const owner = await createMember();
  const room = await createClassroom(org._id, {
    ownership: owner._id,
    fundingMode: mode,
    joinPolicy: "invite_link",
    allowAnonymousJoin: route === "link",
  });
  async function buyer() {
    const member = await createMember({ clerkUserId: "sim_" + randomUUID() });
    const email = randomUUID() + "@example.test";
    const studentId = "student-" + randomUUID();
    const roster =
      route === "link"
        ? null
        : await Roster.create({
            classroomId: room.id,
            organization: org.id,
            studentId,
            email: route === "email" ? email : randomUUID() + "@example.test",
            createdBy: "teacher",
            updatedBy: "teacher",
          });
    const body = {
      orgId: org.clerkOrganizationId,
      classroomId: room.id,
      ...(route === "id" && { studentId }),
    };
    const req = {
      body,
      user: member,
      clerkUser: {
        id: member.clerkUserId,
        primaryEmailAddressId: "a",
        emailAddresses: [{ id: "a", emailAddress: email }],
      },
    };
    const join = () =>
      Enrollment.ensureJoin({
        ...body,
        member,
        studentEmail: email,
        clerkUserId: member.clerkUserId,
      });
    const start = async () =>
      sessions.get(
        (await controller.createStudentCheckout(req, response, raise))
          .sessionId,
      );
    const status = (session) =>
      controller.getStudentCheckoutStatus(
        { ...req, query: { sessionId: session.id } },
        response,
        raise,
      );
    const access = () =>
      Classroom.validateStudentAccess(room.id, member.clerkUserId, org.id);
    return { member, roster, join, start, status, access, req };
  }
  return { org, owner, room, buyer };
}
for (const mode of ["student", "shared", "professor"])
  for (const route of ["link", "email", "id"]) {
    test("enroll and return: " + mode + " / " + route, async () => {
      const { org, owner, room, buyer } = await classroom(mode, route);
      if (mode !== "student") {
        const order = settle(
          await service.createOrgSeatCheckoutSession({
            organization: org,
            member: owner,
            quantity: 1,
            teacherId: mode === "professor" ? owner.id : undefined,
          }),
        );
        await deliver(order);
        await deliver(order);
        const prepaid = await buyer();
        await prepaid.join();
        await prepaid.access();
        const pool = await Pool.findOne({ organization: org.id });
        assert.equal(pool.totalSeats, 1);
        assert.equal(pool.usedSeats, 1);
        assert.equal(
          String(pool.teacherId || ""),
          mode === "professor" ? owner.id : "",
        );
      }
      const user = await buyer();
      await assert.rejects(user.join(), { code: "PAYMENT_REQUIRED" });
      const session = await user.start();
      assert.equal((await user.start()).id, session.id);
      await assert.rejects(user.access(), /Not enrolled/);
      await deliver(settle(session));
      await deliver(session);
      // No browser callback or GET to checkout status.
      assert(await paid.next());
      await user.access();
      const query = {
        organization: org.id,
        classroomId: room.id,
        userId: user.member.id,
      };
      const row = await Enrollment.findOne(query);
      if (user.roster) assert.equal(row.studentId, user.roster.studentId);
      const status = await user.status(session);
      assert.equal(status.enrollmentState, "enrolled");
      assert.equal(status.classroomId, room.id);
      assert.equal(status.orgId, org.clerkOrganizationId);
      await deliver(session);
      await user.join();
      assert.equal(await Enrollment.countDocuments(query), 1);
      assert.equal(await Seat.countDocuments(query), 1);
      assert.equal(await Record.countDocuments({ type: "student_seat" }), 1);
      if (mode !== "student")
        assert.equal(
          (await Pool.findOne({ organization: org.id })).usedSeats,
          1,
        );
    });
  }
test("a lost webhook and interrupted membership service recover without a redirect", async () => {
  const { buyer } = await classroom();
  const user = await buyer();
  const session = settle(await user.start());
  await Record.updateOne(
    { stripeSessionId: session.id },
    { $set: { nextCheckAt: new Date(1) } },
  );
  await paid.next();
  Member.getOrCreateClerkOrgMembership.mock.mockImplementationOnce(async () => {
    throw Error("temporary outage");
  });
  await paid.next();
  await assert.rejects(user.access(), /Not enrolled/);
  await Record.updateOne(
    { stripeSessionId: session.id },
    { $set: { nextCheckAt: new Date(1) } },
  );
  await paid.next();
  await user.access();
  assert.equal(await Seat.countDocuments(), 1);
});
test("a paid return recovers delayed confirmation and cannot revive removed access", async () => {
  const { buyer } = await classroom();
  const user = await buyer();
  const session = settle(await user.start());
  assert.equal((await user.status(session)).enrollmentState, "enrolled");
  await Enrollment.updateOne(
    { userId: user.member.id },
    { $set: { isRemoved: true } },
  );
  await deliver(session);
  await paid.next();
  assert.equal((await user.status(session)).enrollmentState, "held");
  await assert.rejects(user.access(), /Not enrolled/);
});
test("expired and failed sessions may be retried but cannot grant a seat", async () => {
  const { buyer } = await classroom();
  const user = await buyer();
  const a = await user.start();
  a.status = "expired";
  const b = await user.start();
  assert.notEqual(b.id, a.id);
  await handleStripeWebhookEvent({
    type: "checkout.session.async_payment_failed",
    created: Date.now() / 1000,
    data: { object: b },
  });
  const c = await user.start();
  assert.notEqual(c.id, b.id);
  assert.equal(await Seat.countDocuments(), 0);
});
test("revoking a roster match before confirmation blocks automatic admission", async () => {
  const { buyer } = await classroom("student", "id");
  const user = await buyer();
  const session = await user.start();
  await Roster.updateOne(
    { _id: user.roster.id },
    { $set: { status: "revoked" } },
  );
  await deliver(settle(session));
  await paid.next();
  assert.equal((await user.status(session)).enrollmentState, "held");
  await assert.rejects(user.access(), /Not enrolled/);
});
