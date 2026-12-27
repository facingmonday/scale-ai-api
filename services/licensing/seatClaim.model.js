const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");
const { PLAN_KEYS } = require("./planCatalog");
const { makeLicensingError } = require("./licensing.errors");
const {
  assertJoinPolicyAllowed,
  assertRosterAccessAllowed,
} = require("./joinPolicy");

const ORG_PAID_SOURCES = ["org_prepaid", "org_reserved"];
const STUDENT_PAID_SOURCES = ["stripe_student", "student_purchase"];

const seatClaimSchema = new mongoose.Schema({
  classroomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Classroom",
    required: true,
    index: true,
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Member",
    required: true,
    index: true,
  },
  seatPoolId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "SeatPool",
    index: true,
  },
  allocationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "ClassroomSeatAllocation",
    index: true,
  },
  rosterSeatId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "RosterSeat",
    index: true,
  },
  orgSeatReservationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "OrgSeatReservation",
    index: true,
  },
  source: {
    type: String,
    enum: [
      "org_prepaid",
      "org_reserved",
      "stripe_student",
      "student_purchase",
      "teacher_assigned",
      "teacher_open",
      "enterprise",
      "manual_comp",
      "roster_reserved",
      "free_teacher_workspace",
    ],
    required: true,
    index: true,
  },
  status: {
    type: String,
    enum: ["active", "held", "revoked", "expired"],
    default: "active",
    index: true,
  },
  claimedAt: {
    type: Date,
    default: Date.now,
  },
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {},
  },
}).add(baseSchema);

seatClaimSchema.index(
  { classroomId: 1, userId: 1, status: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "active" },
  },
);
seatClaimSchema.index({ organization: 1, classroomId: 1, status: 1 });

seatClaimSchema.statics.ORG_PAID_SOURCES = ORG_PAID_SOURCES;
seatClaimSchema.statics.STUDENT_PAID_SOURCES = STUDENT_PAID_SOURCES;

seatClaimSchema.statics.getPrimaryEmail = function (member) {
  return String(member?.email || member?.maskedEmail || "")
    .trim()
    .toLowerCase();
};

seatClaimSchema.statics.isStudentPaidSource = function (source) {
  return STUDENT_PAID_SOURCES.includes(source);
};

seatClaimSchema.statics.isOrgPaidSource = function (source) {
  if (ORG_PAID_SOURCES.includes(source)) return true;
  if (
    source === "teacher_assigned" ||
    source === "manual_comp" ||
    source === "enterprise"
  ) {
    return true;
  }
  return false;
};

seatClaimSchema.statics.findActiveClaim = function (classroomId, userId) {
  return this.findOne({
    classroomId,
    userId,
    status: "active",
  });
};

seatClaimSchema.statics.holdStudentPaidClaim = async function (
  claim,
  updatedBy,
) {
  const RosterSeat = require("./rosterSeat.model");
  await RosterSeat.releaseForClaim(claim, updatedBy);

  claim.status = "held";
  claim.updatedBy = updatedBy;
  claim.metadata = {
    ...(claim.metadata || {}),
    heldAt: new Date().toISOString(),
  };
  await claim.save();

  return claim;
};

seatClaimSchema.statics.releaseOrgPaidClaim = async function (
  claim,
  organizationId,
  updatedBy,
) {
  const RosterSeat = require("./rosterSeat.model");
  const OrgSeatReservation = require("./orgSeatReservation.model");
  const SeatPool = require("./seatPool.model");

  await RosterSeat.releaseForClaim(claim, updatedBy);

  claim.status = "revoked";
  claim.updatedBy = updatedBy;
  claim.metadata = {
    ...(claim.metadata || {}),
    releasedAt: new Date().toISOString(),
  };
  await claim.save();

  if (claim.seatPoolId || this.isOrgPaidSource(claim.source)) {
    await SeatPool.releaseUsedSeatAtomically({ organizationId,seatPoolId:claim.seatPoolId, updatedBy });
  }

  if (claim.source === "org_reserved") {
    if (claim.orgSeatReservationId) {
      await OrgSeatReservation.findByIdAndUpdate(claim.orgSeatReservationId, {
        $unset: { claimedClassroomId: "" },
        $set: { updatedBy },
      });
    } else {
      await OrgSeatReservation.findOneAndUpdate(
        {
          organization: organizationId,
          claimedBy: claim.userId,
          status: "claimed",
        },
        {
          $unset: { claimedClassroomId: "" },
          $set: { updatedBy },
        },
      );
    }
  }

  return claim;
};

seatClaimSchema.statics.releaseSeatOnRemoval = async function ({
  classroomId,
  userId,
  organizationId,
  updatedBy,
}) {
  const claim = await this.findActiveClaim(classroomId, userId);
  if (!claim) {
    return { action: "none", claim: null };
  }

  if (this.isStudentPaidSource(claim.source)) {
    const held = await this.holdStudentPaidClaim(claim, updatedBy);
    return { action: "held", claim: held };
  }

  const returnsOrganizationSeat =
    Boolean(claim.seatPoolId) || this.isOrgPaidSource(claim.source);
  const released = await this.releaseOrgPaidClaim(
    claim,
    organizationId,
    updatedBy,
  );
  return {
    action: returnsOrganizationSeat ? "released_to_org" : "revoked",
    claim: released,
  };
};

seatClaimSchema.statics.countActiveClassroomClaims = async function (
  classroomId,
) {
  const Enrollment = require("../enrollment/enrollment.model");
  const [claims, enrollments] = await Promise.all([
    this.find({ classroomId, status: "active" }).select("userId").lean(),
    Enrollment.find({ classroomId, isRemoved: false }).select("userId").lean(),
  ]);

  const enrolledUserIds = new Set(enrollments.map((e) => String(e.userId)));

  return claims.filter((claim) => enrolledUserIds.has(String(claim.userId)))
    .length;
};

// Checkout uses the same read-only decision as enrollment. A student's pass
// can cover only this classroom, including when returning after removal.
seatClaimSchema.statics.findFunding = async function ({
  classroom,
  member,
  studentEmail,
  session = null,
}) {
  const SeatPool = require("./seatPool.model");
  const Reservation = require("./orgSeatReservation.model");
  const organization = classroom.organization;
  const scope = {
    organization,
    classroomId: classroom._id,
    userId: member._id,
  };
  const active = await this.findOne({ ...scope, status: "active" }).session(
    session,
  );
  if (active) return { claim: active, decision: "already_claimed" };
  const held = await this.findOne({
    ...scope,
    status: "held",
    source: { $in: STUDENT_PAID_SOURCES },
  })
    .sort({ claimedAt: -1 })
    .session(session);
  if (held) return { claim: held, decision: "student_returning" };

  if (classroom.fundingMode==="student") return null;
  const teacherId=classroom.fundingMode==="professor" ? classroom.ownership : null;
  if (classroom.fundingMode==="professor" && !teacherId) throw new Error("Missing classroom owner.");
  const pool = await SeatPool.findOne({
    organization,teacherId,
    planKey: PLAN_KEYS.ORG_SEATS,
    status: { $in: ["active", "manual"] },
  }).session(session);
  if (!pool || pool.usedSeats >= pool.totalSeats) return null;

  const email = Reservation.normalizeEmail(studentEmail || member.email);
  const reserved =
    email &&
    (await Reservation.findReservedForEmail(organization, email,teacherId).session(
      session,
    ));
  if (reserved)
    return { pool, reservation: reserved, decision: "org_reserved" };

  const reservedCount = await Reservation.countDocuments({
    organization,teacherId,
    status: "reserved",
  }).session(session);
  if (pool.usedSeats + reservedCount >= pool.totalSeats) return null;

  // A released reservation may follow its original user to an available
  // seat, but cannot consume an email reservation belonging to someone else.
  const released = await Reservation.findOne({
    organization,teacherId,
    status: "claimed",
    claimedBy: member._id,
    claimedClassroomId: null,
  }).session(session);
  if (released)
    return { pool, reservation: released, decision: "org_reserved" };
  return { pool, decision: "org_prepaid" };
};

// Resolve the funding source and write the debit, reservation and claim
// together. Concurrent joins retry against the committed classroom claim.
seatClaimSchema.statics.applyFunding = async function ({
  classroom,
  member,
  studentEmail,
  rosterSeat,
  clerkUserId,
  manual = false,
  reason,
}) {
  const RosterSeat = require("./rosterSeat.model");
  const scope = {
    organization: classroom.organization,
    classroomId: classroom._id,
    userId: member._id,
  };
  try {
    return await this.db.transaction(async (session) => {
      const funding = await this.findFunding({
        classroom,
        member,
        studentEmail,
        session,
      });
      if (!funding) {
        if (manual)
          throw makeLicensingError(
            "No prepaid seat available. Buy seats or invite this student to pay for the class.",
            409,
            "NO_SEATS_AVAILABLE",
          );
        throw makeLicensingError(
          "Payment is required to join this classroom.",
          402,
          "PAYMENT_REQUIRED",
          {
            classroomId: classroom._id,
            organizationId: classroom.organization,
            planKey: PLAN_KEYS.STUDENT_CLASS_PASS,
          },
        );
      }
      if (funding.decision === "already_claimed") return funding;

      const { pool, reservation } = funding;
      let claim = funding.claim;
      if (pool) {
        // Writing the pool serializes concurrent claims on the last seat.
        pool.usedSeats += 1;
        pool.updatedBy = clerkUserId;
        await pool.save({ session });
        if (reservation) {
          reservation.status = "claimed";
          reservation.claimedBy = member._id;
          reservation.claimedAt = new Date();
          reservation.claimedClassroomId = classroom._id;
          reservation.updatedBy = clerkUserId;
          await reservation.save({ session });
        }
        claim = new this({
          ...scope,
          seatPoolId: pool._id,
          orgSeatReservationId: reservation?._id,
          source:
            manual && !reservation ? "teacher_assigned" : funding.decision,
          createdBy: clerkUserId,
          metadata: manual ? { grantedBy: clerkUserId, reason } : {},
        });
      }
      if (rosterSeat) {
        const attached = await RosterSeat.updateOne(
          {
            _id: rosterSeat._id,
            organization: scope.organization,
            classroomId: scope.classroomId,
            status: "reserved",
          },
          {
            $set: {
              status: "claimed",
              claimedBy: member._id,
              claimedAt: new Date(),
              updatedBy: clerkUserId,
            },
          },
          { session },
        );
        if (!attached.matchedCount)
          throw makeLicensingError(
            "Roster entry unavailable.",
            409,
            "ROSTER_ONLY",
          );
      }
      claim.status = "active";
      claim.rosterSeatId = rosterSeat?._id;
      claim.updatedBy = clerkUserId;
      await claim.save({ session });
      return { claim, pool, decision: pool ? claim.source : funding.decision };
    });
  } catch (error) {
    // A Stripe confirmation can race a prepaid join. The losing transaction
    // rolls back, including its pool debit.
    if (error.code !== 11000) throw error;
    const claim = await this.findOne({ ...scope, status: "active" });
    if (!claim) throw error;
    return { claim, decision: "already_claimed" };
  }
};

seatClaimSchema.statics.claimSeatOrRequireCheckout = async function ({
  classroom,
  organization,
  member,
  clerkUserId,
  studentEmail,
  studentId,
  joinSource = "invite_link",
}) {
  const policy = require("./enrollmentWindow");
  const existing = await this.findActiveClaim(classroom._id, member._id);
  if (existing) {
    return { allowed: true, claim: existing, decision: "already_claimed" };
  }

  const joinPolicy = classroom.joinPolicy || "invite_link";

  const rosterSeat = await policy.joinReservation(
    classroom,
    studentEmail || this.getPrimaryEmail(member),
    studentId,
  );
  const reservedAfterDeadline = !!rosterSeat && policy.expired(classroom);
  assertJoinPolicyAllowed({
    classroom,
    organization,
    joinPolicy,
    joinSource: reservedAfterDeadline ? "invite_link" : joinSource,
  });

  assertRosterAccessAllowed({
    classroom,
    rosterSeat,
    joinPolicy,
  });

  const funding = await this.applyFunding({
    classroom,
    member,
    studentEmail,
    rosterSeat,
    clerkUserId,
  });
  return { allowed: true, ...funding };
};

const SeatClaim = mongoose.model("SeatClaim", seatClaimSchema);

module.exports = SeatClaim;
