const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const Stripe = require("stripe");
const { randomUUID } = require("node:crypto");
const { setupTestDb, teardownTestDb } = require("../../test/helpers/db");
const {
  createClassroom,
  createMember,
  createOrganization,
} = require("../../test/helpers/factories");
const SeatClaim = require("../licensing/seatClaim.model");
const SeatPool = require("../licensing/seatPool.model");
const SeatCredit = require("../licensing/seatCredit.model");
const Record = require("../licensing/stripeCheckoutRecord.model");

// Exercise the actual raw-body router and Stripe's test signature helper.
// No provider credentials, sessions, or payment methods are used.
test("Stripe webhook delivery for classroom and organization seats", async (t) => {
  const settings = {
    STRIPE_SECRET_KEY: "sk_test_offline",
    STRIPE_WEBHOOK_SECRET: "whsec_" + randomUUID(),
    STRIPE_SEAT_PRICE_ID: "price_offline",
  };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  await setupTestDb({ replicaSet: true });
  t.after(teardownTestDb);
  await Promise.all(
    [SeatClaim, SeatPool, SeatCredit, Record].map((m) => m.init()),
  );
  const stripe = new Stripe(settings.STRIPE_SECRET_KEY);
  const app = express();
  const path = "/v1/webhooks/stripe";
  app.use(path, require("../webhooks/stripe"));
  const org = await createOrganization();
  const purchaser = await createMember({ clerkUserId: "sim_checkout" });
  // Deliver an eligible payment well after the grace period.
  const end = Math.floor(Date.now() / 1000) - 3600;
  const room = await createClassroom(org._id, {
    enrollmentEndsAt: new Date(end * 1000),
  });
  const student = {
    id: "cs_test_student",
    payment_status: "paid",
    created: end - 60,
    metadata: {
      type: "student_seat",
      organizationId: org.id,
      classroomId: room.id,
      purchaserUserId: purchaser.id,
      checkoutStartedAt: new Date((end - 60) * 1000).toISOString(),
      quantity: "1",
    },
  };
  function deliver(session, type, created, signature = "valid") {
    const payload = JSON.stringify({
      type,
      created,
      data: { object: session },
    });
    const req = request(app).post(path).type("json");
    if (signature !== "absent") {
      const secret =
        signature === "valid" ? settings.STRIPE_WEBHOOK_SECRET : "whsec_other";
      req.set(
        "stripe-signature",
        stripe.webhooks.generateTestHeaderString({ payload, secret }),
      );
    }
    return req.send(payload);
  }
  const completed = "checkout.session.completed";
  const succeeded = "checkout.session.async_payment_succeeded";
  const failed = "checkout.session.async_payment_failed";
  const orgStatus =
    require("../licensing/licensing.controller").getOrgCheckoutStatus;
  app.get("/status", (req, res, next) => {
    req.organization = org;
    req.user = purchaser;
    return orgStatus(req, res, next);
  });
  async function assertStatus(sessionId, status) {
    const { body } = await request(app)
      .get("/status")
      .query({ sessionId })
      .expect(200);
    assert.equal(body.data.status, status);
  }
  await t.test(
    "missing and incorrect signatures have no billing effect",
    async () => {
      await deliver(student, completed, end, "absent").expect(400);
      await deliver(student, completed, end, "wrong").expect(400);
      assert.equal(await Record.countDocuments(), 0);
      assert.equal(await SeatClaim.countDocuments(), 0);
    },
  );
  await t.test(
    "delayed payments use payment time and only credit a successful event once",
    async () => {
      const unpaid = { ...student, payment_status: "unpaid" };
      await deliver(unpaid, completed, end - 1).expect(200);
      assert.equal(await Record.countDocuments(), 0);
      await deliver(
        unpaid,
        "checkout.session.async_payment_failed",
        end,
      ).expect(200);
      assert.equal(await SeatClaim.countDocuments(), 0);
      assert.equal(await Record.countDocuments({ status: "failed" }), 1);
      await deliver(student, succeeded, end + 900).expect(200);
      await deliver(student, succeeded, end + 900).expect(200);
      await deliver(
        unpaid,
        "checkout.session.async_payment_failed",
        end,
      ).expect(200);
      assert.equal(await SeatClaim.countDocuments(), 1);
      const claim = await SeatClaim.findOne({ userId: purchaser._id });
      assert.equal(claim.status, "active");
      assert.equal(+claim.metadata.paidAt, (end + 900) * 1000);
      assert.equal(await Record.countDocuments({ status: "completed" }), 1);
    },
  );
  await t.test(
    "a separate late payment stays held and cannot replace the enrolled seat",
    async () => {
      const late = { ...student, id: "cs_test_late" };
      await deliver(late, completed, end + 901).expect(200);
      await deliver(late, completed, end + 901).expect(200);
      assert.equal(await SeatClaim.countDocuments({ status: "active" }), 1);
      assert.equal(
        await SeatClaim.countDocuments({
          userId: purchaser._id,
          status: "held",
          "metadata.stripeSessionId": late.id,
        }),
        1,
      );
    },
  );
  await t.test(
    "a failed organization checkout grants nothing and ends the wait",
    async () => {
      const order = {
        id: "cs_test_org_failure",
        payment_status: "unpaid",
        metadata: {
          type: "org_seats",
          organizationId: org.id,
          purchaserUserId: purchaser.id,
          quantity: "3",
        },
      };
      await deliver(order, completed, end).expect(200);
      await assertStatus(order.id, "pending");
      await deliver(order, failed, end + 1).expect(200);
      await deliver(order, failed, end + 1).expect(200);
      await assertStatus(order.id, "failed");
      assert.equal(await SeatCredit.countDocuments(), 0);
      assert.equal(
        await Record.countDocuments({ stripeSessionId: order.id }),
        1,
      );
      const { auditSeatCredits } = require("../licensing/seatCredit.audit");
      const audit = await auditSeatCredits(Record.db);
      assert.equal(audit.ready, true);
    },
  );
  await t.test(
    "a replayed organization checkout grants the purchased quantity once",
    async () => {
      const order = {
        id: "cs_test_institution",
        payment_status: "paid",
        metadata: {
          type: "org_seats",
          organizationId: org.id,
          purchaserUserId: purchaser.id,
          quantity: "3",
        },
      };
      await deliver(order, completed, end).expect(200);
      await deliver(order, completed, end).expect(200);
      await assertStatus(order.id, "completed");
      await assertStatus(student.id, "pending");
      assert.equal(
        await SeatCredit.countDocuments({ organization: org._id }),
        1,
      );
      assert.equal(
        (await SeatPool.findOne({ organization: org._id })).totalSeats,
        3,
      );
    },
  );
  await t.test(
    "roster ID checkout preserves the roster match without using someone else's prepaid reservation",
    async (t) => {
      const Roster = require("../licensing/rosterSeat.model");
      const Reservations = require("../licensing/orgSeatReservation.model");
      const other = await createOrganization();
      const restricted = await createClassroom(other._id, {
        joinPolicy: "roster_only",
      });
      const email = "campus@example.com";
      const entry = await Roster.create({
        organization: other._id,
        classroomId: restricted._id,
        email,
        studentId: "A-123",
        createdBy: "teacher",
        updatedBy: "teacher",
      });
      await require("../../test/helpers/factories").createSeatPool(other._id, {
        totalSeats: 1,
      });
      const reserved = await Reservations.createReservation({
        organization: other,
        email,
        createdBy: "teacher",
      });
      const { getStripeClient } = require("./stripe.service");
      const create = t.mock.method(
        getStripeClient().checkout.sessions,
        "create",
        async () => ({
          id: "cs_test_roster",
          url: "https://checkout.stripe.test/roster",
        }),
      );
      const {
        createStudentCheckout,
      } = require("../licensing/licensing.controller");
      const req = {
        user: purchaser,
        organization: other,
        clerkUser: {
          primaryEmailAddressId: "primary",
          emailAddresses: [
            { id: "primary", emailAddress: "personal@example.com" },
          ],
        },
        body: { classroomId: restricted.id, studentId: "missing" },
      };
      const res = { json: (value) => value };
      await assert.rejects(
        createStudentCheckout(req, res, (error) => {
          throw error;
        }),
        { code: "ROSTER_ONLY" },
      );
      assert.equal(create.mock.callCount(), 0);
      req.body.studentId = entry.studentId;
      const checkout = await createStudentCheckout(req, res, assert.fail);
      const { metadata } = create.mock.calls[0].arguments[0];
      assert.equal(metadata.rosterSeatId, entry.id);
      assert.equal(metadata.studentId, undefined);
      await deliver(
        { id: checkout.data.sessionId, payment_status: "paid", metadata },
        completed,
        Math.floor(Date.now() / 1000),
      ).expect(200);
      const claim = await SeatClaim.findActiveClaim(
        restricted._id,
        purchaser._id,
      );
      assert.equal(claim.source, "stripe_student");
      assert.equal(String(claim.rosterSeatId), entry.id);
      assert.equal((await Roster.findById(entry._id)).status, "claimed");
      assert.equal(
        (await Reservations.findById(reserved._id)).status,
        "reserved",
      );
    },
  );
});
