const test = require("node:test");
const assert = require("node:assert/strict");
const {
  setupTestDb,
  teardownTestDb,
  clearCollections,
} = require("../../test/helpers/db");
const { assertRejectsWithCode } = require("../../test/helpers/assertErrors");
const {
  createOrganization,
  createSeatPool,
} = require("../../test/helpers/factories");

const OrgSeatReservation = require("./orgSeatReservation.model");

test("orgSeatReservation integration", async (t) => {
  await setupTestDb({ replicaSet: true });
  t.after(async () => {
    await teardownTestDb();
  });

  await t.test("createReservation reserves email against pool", async () => {
    await clearCollections();
    const org = await createOrganization();
    await createSeatPool(org._id, { totalSeats: 5, usedSeats: 0 });

    const reservation = await OrgSeatReservation.createReservation({
      organization: org,
      email: "Reserve@Example.com",
      createdBy: "admin_test",
    });

    assert.equal(reservation.email, "reserve@example.com");
    assert.equal(reservation.status, "reserved");
  });

  await t.test(
    "an email reservation and an unreserved join cannot spend the same seat",
    async () => {
      await clearCollections();
      const {
        createMember,
        createClassroom,
      } = require("../../test/helpers/factories");
      const SeatClaim = require("./seatClaim.model");
      const SeatPool = require("./seatPool.model");
      const organization = await createOrganization();
      await createSeatPool(organization._id, { totalSeats: 1 });
      const classroom = await createClassroom(organization._id);
      const member = await createMember();
      const results = await Promise.allSettled([
        OrgSeatReservation.createReservation({
          organization,
          email: "named@example.com",
          createdBy: "teacher",
        }),
        SeatClaim.applyFunding({
          classroom,
          member,
          clerkUserId: member.clerkUserId,
          studentEmail: "other@example.com",
        }),
      ]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      const error = results.find((r) => r.status === "rejected").reason;
      assert.ok(
        ["PAYMENT_REQUIRED", "NO_SEATS_AVAILABLE"].includes(error.code),
      );
      const { usedSeats, reservedUnclaimed } =
        await SeatPool.getOrgSeatAvailability(organization._id);
      assert.equal(usedSeats + reservedUnclaimed, 1);
    },
  );

  await t.test("createReservation rejects invalid email", async () => {
    await clearCollections();
    const org = await createOrganization();
    await createSeatPool(org._id, { totalSeats: 5 });

    await assertRejectsWithCode(
      OrgSeatReservation.createReservation({
        organization: org,
        email: "not-an-email",
        createdBy: "admin_test",
      }),
      "INVALID_EMAIL",
      { statusCode: 400 },
    );
  });

  await t.test("revokeReservation revokes unclaimed reservation", async () => {
    await clearCollections();
    const org = await createOrganization();
    await createSeatPool(org._id, { totalSeats: 5 });

    const reservation = await OrgSeatReservation.createReservation({
      organization: org,
      email: "revoke@example.com",
      createdBy: "admin_test",
    });

    const revoked = await OrgSeatReservation.revokeReservation({
      organization: org,
      reservationId: reservation._id,
      updatedBy: "admin_test",
    });

    assert.equal(revoked.status, "revoked");
  });
});
