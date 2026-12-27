const test = require("node:test");
const assert = require("node:assert/strict");
const {
  setupTestDb,
  teardownTestDb,
  clearCollections,
  mongoose,
} = require("../../test/helpers/db");
const {
  createOrganization,
  createClassroom,
  createMember,
  createEnrollment,
  createSeatPool,
  createSeatClaim,
} = require("../../test/helpers/factories");

const SeatClaim = require("./seatClaim.model");
const SeatPool = require("./seatPool.model");
const OrgSeatReservation = require("./orgSeatReservation.model");
const Enrollment = require("../enrollment/enrollment.model");
const Member = require("../members/member.model");

test("seat lifecycle integration", async (t) => {
  await setupTestDb({ replicaSet: true });
  t.after(async () => {
    await teardownTestDb();
  });

  await t.test("org prepaid remove returns seat to pool", async () => {
    await clearCollections();
    const org = await createOrganization();
    const classroomA = await createClassroom(org._id);
    const classroomB = await createClassroom(org._id);
    const userId = new mongoose.Types.ObjectId();
    const clerkUserId = "seat_lifecycle_test_user";
    const pool = await createSeatPool(org._id, { totalSeats: 10 });

    const claim = await createSeatClaim({
      classroomId: classroomA._id,
      userId,
      organizationId: org._id,
      overrides: {
        seatPoolId: pool._id,
        source: "org_prepaid",
        createdBy: clerkUserId,
      },
    });

    pool.usedSeats = 1;
    await pool.save();

    await createEnrollment({
      classroomId: classroomA._id,
      userId,
      organizationId: org._id,
      overrides: { createdBy: clerkUserId },
    });

    const result = await SeatClaim.releaseSeatOnRemoval({
      classroomId: classroomA._id,
      userId,
      organizationId: org._id,
      updatedBy: clerkUserId,
    });

    assert.equal(result.action, "released_to_org");

    const updatedClaim = await SeatClaim.findById(claim._id);
    assert.equal(updatedClaim.status, "revoked");

    const updatedPool = await SeatPool.findById(pool._id);
    assert.equal(updatedPool.usedSeats, 0);

    // A paid pass is scoped to its original classroom.
    const stripeClaim = await createSeatClaim({
      classroomId: classroomA._id,
      userId,
      organizationId: org._id,
      overrides: { source: "stripe_student", createdBy: clerkUserId },
    });

    const holdResult = await SeatClaim.releaseSeatOnRemoval({
      classroomId: classroomA._id,
      userId,
      organizationId: org._id,
      updatedBy: clerkUserId,
    });
    assert.equal(holdResult.action, "held");

    const updatedStripeClaim = await SeatClaim.findById(stripeClaim._id);
    assert.equal(updatedStripeClaim.status, "held");

    const member = { _id: userId };
    const join = (classroom) =>
      SeatClaim.claimSeatOrRequireCheckout({
        classroom,
        member,
        organization: org,
        clerkUserId,
      });
    const nextClass = await join(classroomB);
    assert.equal(nextClass.claim.source, "org_prepaid");
    const returning = await join(classroomA);
    assert.equal(returning.claim.id, stripeClaim.id);
    assert.equal(returning.claim.status, "active");
    assert.equal((await SeatPool.findById(pool._id)).usedSeats, 1);
  });

  await t.test("teacher-open remove revokes access without changing the pool", async () => {
    await clearCollections();
    const org = await createOrganization();
    const classroom = await createClassroom(org._id);
    const userId = new mongoose.Types.ObjectId();
    const clerkUserId = "teacher_open_remove_user";
    const pool = await createSeatPool(org._id, {
      totalSeats: 0,
      usedSeats: 0,
    });
    const claim = await createSeatClaim({
      classroomId: classroom._id,
      userId,
      organizationId: org._id,
      overrides: { source: "teacher_open", createdBy: clerkUserId },
    });

    const result = await SeatClaim.releaseSeatOnRemoval({
      classroomId: classroom._id,
      userId,
      organizationId: org._id,
      updatedBy: clerkUserId,
    });

    assert.equal(result.action, "revoked");
    assert.equal((await SeatClaim.findById(claim._id)).status, "revoked");
    assert.equal((await SeatPool.findById(pool._id)).usedSeats, 0);
  });

  await t.test("org reserved remove keeps reservation claimed and reclaims on rejoin", async () => {
    await clearCollections();
    const org = await createOrganization();
    const classroomA = await createClassroom(org._id);
    const classroomB = await createClassroom(org._id);
    const orgUserId = new mongoose.Types.ObjectId();
    const clerkUserId = "seat_reserved_user";
    const suffix = Date.now();
    const pool = await createSeatPool(org._id, { totalSeats: 10 });

    const reservation = await OrgSeatReservation.create({
      email: `student-${suffix}@example.com`,
      status: "claimed",
      claimedBy: orgUserId,
      claimedAt: new Date(),
      claimedClassroomId: classroomA._id,
      organization: org._id,
      createdBy: clerkUserId,
      updatedBy: clerkUserId,
    });

    await createSeatClaim({
      classroomId: classroomA._id,
      userId: orgUserId,
      organizationId: org._id,
      overrides: {
        seatPoolId: pool._id,
        orgSeatReservationId: reservation._id,
        source: "org_reserved",
        createdBy: clerkUserId,
      },
    });

    pool.usedSeats = 1;
    await pool.save();

    const releaseResult = await SeatClaim.releaseSeatOnRemoval({
      classroomId: classroomA._id,
      userId: orgUserId,
      organizationId: org._id,
      updatedBy: clerkUserId,
    });

    assert.equal(releaseResult.action, "released_to_org");

    const updatedReservation = await OrgSeatReservation.findById(reservation._id);
    assert.equal(updatedReservation.status, "claimed");
    assert.equal(updatedReservation.claimedBy.toString(), orgUserId.toString());
    assert.equal(updatedReservation.claimedClassroomId, undefined);

    const updatedPool = await SeatPool.findById(pool._id);
    assert.equal(updatedPool.usedSeats, 0);

    const reclaimed = await SeatClaim.claimSeatOrRequireCheckout({
      classroom: classroomB,
      organization: org,
      member: { _id: orgUserId },
      clerkUserId,
    });
    assert.equal(reclaimed.claim.source, "org_reserved");
    assert.equal(
      String(reclaimed.claim.orgSeatReservationId),
      String(reservation._id),
    );

    const finalPool = await SeatPool.findById(pool._id);
    assert.equal(finalPool.usedSeats, 1);
  });

  await t.test("countActiveClassroomClaims ignores claims without enrollment", async () => {
    await clearCollections();
    const org = await createOrganization();
    const classroomA = await createClassroom(org._id);
    const clerkUserId = "count_claims_user";

    await createSeatClaim({
      classroomId: classroomA._id,
      userId: new mongoose.Types.ObjectId(),
      organizationId: org._id,
      overrides: { source: "stripe_student", createdBy: clerkUserId },
    });

    const enrolledUserId = new mongoose.Types.ObjectId();
    await createSeatClaim({
      classroomId: classroomA._id,
      userId: enrolledUserId,
      organizationId: org._id,
      overrides: { source: "org_prepaid", createdBy: clerkUserId },
    });
    await createEnrollment({
      classroomId: classroomA._id,
      userId: enrolledUserId,
      organizationId: org._id,
      overrides: { createdBy: clerkUserId },
    });

    const count = await SeatClaim.countActiveClassroomClaims(classroomA._id);
    assert.equal(count, 1);
  });

  await t.test("transfer moves claim without changing usedSeats", async () => {
    await clearCollections();
    const org = await createOrganization();
    const classroomA = await createClassroom(org._id);
    const classroomB = await createClassroom(org._id);
    const clerkUserId = "transfer_user";
    const pool = await createSeatPool(org._id, { totalSeats: 10, usedSeats: 3 });
    const transferUserId = new mongoose.Types.ObjectId();

    await Member.create({
      _id: transferUserId,
      clerkUserId: `transfer_${Date.now()}`,
      email: `transfer-${Date.now()}@example.com`,
      firstName: "Transfer",
      lastName: "Student",
      organizationMemberships: [],
      createdAt: new Date(),
      createdBy: clerkUserId,
      updatedBy: clerkUserId,
    });

    await createEnrollment({
      classroomId: classroomA._id,
      userId: transferUserId,
      organizationId: org._id,
      overrides: { createdBy: clerkUserId },
    });

    await createSeatClaim({
      classroomId: classroomA._id,
      userId: transferUserId,
      organizationId: org._id,
      overrides: {
        seatPoolId: pool._id,
        source: "org_prepaid",
        createdBy: clerkUserId,
      },
    });

    const result = await Enrollment.transferStudentBetweenClassrooms({
      organizationId: org._id,
      fromClassroomId: classroomA._id,
      toClassroomId: classroomB._id,
      userId: transferUserId,
      performedByClerkUserId: clerkUserId,
    });

    assert.ok(result.seatClaim);
    assert.equal(String(result.seatClaim.classroomId), String(classroomB._id));

    const poolAfterTransfer = await SeatPool.findById(pool._id);
    assert.equal(poolAfterTransfer.usedSeats, 3);
  });
});

test("per-classroom student funding", async (t) => {
  await setupTestDb({ replicaSet: true });
  t.after(teardownTestDb);
  const organization = await createOrganization();
  const a = await createClassroom(organization._id);
  const b = await createClassroom(organization._id, {
    billingMode: "teacher_paid_roster",
    studentPaysAllowed: false,
  });
  const actor = "teacher";
  const student = await createMember();
  const join = (classroom, member, studentEmail) =>
    SeatClaim.claimSeatOrRequireCheckout({
      classroom,
      organization,
      member,
      studentEmail,
      clerkUserId: member.clerkUserId,
    });

  await t.test(
    "a student pass cannot move by leaving, orphaning a claim or using teacher transfer",
    async () => {
      const claim = await createSeatClaim({
        organizationId: organization._id,
        classroomId: a._id,
        userId: student._id,
        overrides: { source: "stripe_student" },
      });
      await assert.rejects(join(b, student), { code: "PAYMENT_REQUIRED" });
      await createEnrollment({
        organizationId: organization._id,
        classroomId: a._id,
        userId: student._id,
      });
      await assert.rejects(
        Enrollment.transferStudentBetweenClassrooms({
          organizationId: organization._id,
          fromClassroomId: a._id,
          toClassroomId: b._id,
          userId: student._id,
          performedByClerkUserId: actor,
        }),
        { code: "SEAT_NOT_TRANSFERABLE" },
      );
      assert.ok(await Enrollment.findByClassAndUser(a._id, student._id));
      assert.equal(
        await Enrollment.findByClassAndUser(b._id, student._id),
        null,
      );
      await Enrollment.leaveClassroom({
        classroomId: a._id,
        userId: student._id,
        organizationId: organization._id,
        updatedBy: actor,
      });
      await assert.rejects(join(b, student), { code: "PAYMENT_REQUIRED" });
      const result = await Enrollment.grantOrgSeatAndEnroll({
        classroom: a,
        organization,
        member: student,
        grantedBy: actor,
      });
      assert.equal(result.claim.id, claim.id);
      assert.equal(result.enrollment.isRemoved, false);
      assert.equal(await Enrollment.countDocuments({ userId: student._id }), 1);
      assert.equal(await SeatClaim.countDocuments({ userId: student._id }), 1);
    },
  );

  const pool = await createSeatPool(organization._id, { totalSeats: 3 });
  await t.test(
    "manual enrollment respects reserved email seats even when all other seats are taken",
    async () => {
      const email = "named@example.test";
      await OrgSeatReservation.createReservation({
        organization,
        email,
        createdBy: actor,
      });
      const learner = await createMember();
      await Promise.all([join(a, learner), join(a, learner)]);
      assert.equal((await SeatPool.findById(pool._id)).usedSeats, 1);
      const results = await Promise.allSettled([
        join(b, learner),
        join(b, student),
      ]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(
        results.find((r) => r.status === "rejected").reason.code,
        "PAYMENT_REQUIRED",
      );
      assert.equal((await SeatPool.findById(pool._id)).usedSeats, 2);
      const named = await createMember();
      const grant = await Enrollment.grantOrgSeatAndEnroll({
        classroom: a,
        organization,
        member: named,
        studentEmail: email,
        grantedBy: actor,
      });
      assert.equal(grant.claim.source, "org_reserved");
      assert.equal((await SeatPool.findById(pool._id)).usedSeats, 3);
      await assert.rejects(join(b, named, email), { code: "PAYMENT_REQUIRED" });
      assert.equal((await SeatPool.findById(pool._id)).usedSeats, 3);
    },
  );
});
