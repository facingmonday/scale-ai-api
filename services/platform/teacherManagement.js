const { clerkClient } = require("@clerk/express");
const { isObjectIdOrHexString: valid } = require("mongoose");
const Organization = require("../organizations/organization.model");
const Classroom = require("../classroom/classroom.model");
const SeatCredit = require("../licensing/seatCredit.model");
const SeatPool = require("../licensing/seatPool.model");
const Reservation = require("../licensing/orgSeatReservation.model");
const { teachers, teacherMembership, pages, fail } = require("./staff");

async function invitations(organizationId) {
  const list = await pages((page) =>
    clerkClient.organizations.getOrganizationInvitationList({
      organizationId,
      status: ["pending"],
      ...page,
    }),
  );
  return list
    .filter(
      (i) =>
        i.organizationId === organizationId &&
        i.status === "pending" &&
        i.role === "org:member" &&
        i.privateMetadata?.scaleTeacherOrganization === organizationId,
    )
    .map(({ id, emailAddress, expiresAt }) => ({
      id,
      emailAddress,
      expiresAt,
    }));
}

// Present one enrollment policy and one copy of each balance per school.
// A shared balance is never multiplied by the number of teachers.
async function directory() {
  const schools = await Organization.find(Organization.workspaceFilter())
    .select("name fundingMode clerkOrganizationId")
    .sort({ name: 1 })
    .lean();
  const results = [];
  // Bound Clerk concurrency even for a long list of institutions.
  for (const school of schools) {
    const scope = { organization: school._id };
    const [staff, pending, rooms, pools, reserved] = await Promise.all([
      teachers(school, { includeSuspended: true }),
      invitations(school.clerkOrganizationId),
      Classroom.find(scope).select("ownership fundingMode").lean(),
      SeatPool.find({
        ...scope,
        planKey: "org_seats",
        status: { $in: ["active", "manual"] },
      })
        .select("teacherId totalSeats usedSeats")
        .lean(),
      Reservation.aggregate([
        { $match: { ...scope, status: "reserved" } },
        { $group: { _id: "$teacherId", count: { $sum: 1 } } },
      ]),
    ]);
    const owned = new Map();
    for (const room of rooms) {
      const key = String(room.ownership);
      owned.set(key, (owned.get(key) || 0) + 1);
    }
    const counts = new Map(reserved.map((r) => [String(r._id), r.count]));
    results.push({
      _id: school._id,
      name: school.name,
      fundingMode: school.fundingMode,
      modes: [
        ...new Set([school.fundingMode, ...rooms.map((r) => r.fundingMode)]),
      ],
      teachers: staff.map((t) => ({
        ...t,
        owned: owned.get(String(t._id)) || 0,
      })),
      pending,
      pools: pools.map((p) => ({
        teacherId: p.teacherId || null,
        ...SeatPool.computeOrgSeatAvailability({
          totalSeats: p.totalSeats,
          usedSeats: p.usedSeats,
          reservedUnclaimed: counts.get(String(p.teacherId || null)) || 0,
        }),
      })),
    });
  }
  return results;
}

async function changeAccess(req) {
  const suspended = req.body?.suspended;
  if (typeof suspended !== "boolean") throw fail("Select suspend or restore.");
  const org = req.organization;
  const { teacher, membership } = await teacherMembership(
    org,
    req.params.teacherId,
  );
  req.auditTarget = String(teacher._id);
  if (
    (membership.privateMetadata.scaleTeacherSuspended === true) !==
    suspended
  ) {
    // Merge just the suspension flag. Never set the teacher approval marker
    // here, even if Clerk changes the membership while this request runs.
    await clerkClient.organizations.updateOrganizationMembershipMetadata({
      organizationId: org.clerkOrganizationId,
      userId: teacher.clerkUserId,
      privateMetadata: { scaleTeacherSuspended: suspended },
    });
  }
  return { suspended };
}

async function grants(req) {
  const organization = req.organization._id;
  const teacherId = req.query.teacherId ?? null;
  if (teacherId !== null && !valid(teacherId)) throw fail("Select a teacher.");
  if (teacherId) await teacherMembership(req.organization, teacherId);
  req.auditTarget = teacherId || "shared";
  const balance = await SeatPool.getOrgSeatPoolSummary(organization, teacherId);
  const history = balance.poolId
    ? await SeatCredit.find({
        organization,
        seatPoolId: balance.poolId,
        source: "platform",
      })
        .select("referenceId quantity createdDate reversedAt")
        .sort({ _id: -1 })
        .lean()
    : [];
  return { balance, history };
}

// This only reverses an exact platform grant. The transaction contends on
// the same pool document as enrollment, reservations and other credits.
async function reverseGrant(req) {
  const organization = req.organization._id;
  const actor = req.clerkUser.id;
  const id = req.params.creditId;
  if (!valid(id)) throw fail("Grant not found.", 404);
  req.auditTarget = id;
  return SeatCredit.db.transaction(async (session) => {
    const credit = await SeatCredit.findOne({
      _id: id,
      organization,
      source: "platform",
    }).session(session);
    if (!credit) throw fail("Grant not found.", 404);
    if (credit.reversedAt) return { duplicate: true };
    const pool = await SeatPool.findOne({
      _id: credit.seatPoolId,
      organization,
      planKey: "org_seats",
      status: { $in: ["active", "manual"] },
    }).session(session);
    if (!pool) throw fail("The original balance is no longer active.", 409);
    const reserved = await Reservation.countDocuments({
      organization,
      teacherId: pool.teacherId || null,
      status: "reserved",
    }).session(session);
    if (pool.totalSeats - pool.usedSeats - reserved < credit.quantity)
      throw fail(
        "There are not enough unused, unreserved seats to reverse this grant.",
        409,
      );
    pool.totalSeats -= credit.quantity;
    pool.updatedBy = actor;
    await pool.save({ session });
    credit.reversedAt = new Date();
    credit.reversedBy = actor;
    credit.updatedBy = actor;
    await credit.save({ session });
    return { duplicate: false, total: pool.totalSeats };
  });
}

module.exports = { directory, invitations, changeAccess, grants, reverseGrant };
