const mongoose = require("mongoose");
const Classroom = require("./classroom.model");
const Challenge = require("../challenge/challenge.model");
const SeatPool = require("../licensing/seatPool.model");
const Seat = require("../licensing/rosterSeat.model");
const {
  defaultPoints,
  gradebookAvailable,
} = require("../../lib/gradingSettings");
const { evaluateClassroomReadiness } = require("./classroomReadiness.service");

async function semesterSetup(classroom) {
  const scope = {
    classroomId: classroom._id,
    organization: classroom.organization,
  };
  const [readiness, seats, pool, scheduled] = await Promise.all([
    evaluateClassroomReadiness({
      classroomId: classroom._id,
      organizationId: scope.organization,
      operation: "preview",
    }),
    Seat.find({ ...scope, status: { $ne: "revoked" } })
      .select("status studentId lmsUsername")
      .lean(),
    SeatPool.getOrgSeatAvailability(scope.organization),
    Challenge.findOne({
      ...scope,
      week: { $gt: 0 },
      $or: [
        { isPublished: true },
        { publishAt: { $type: "date" }, publishMode: { $ne: "MANUAL" } },
      ],
    })
      .sort({ week: 1 })
      .select("title publishAt isPublished")
      .lean(),
  ]);
  const reserved = seats.filter((s) => s.status === "reserved").length;
  const shortfall =
    classroom.billingMode === "teacher_paid_roster"
      ? Math.max(0, reserved - pool.floatingAvailable)
      : 0;
  const needsRoster =
    classroom.joinPolicy === "roster_only" ||
    classroom.allowAnonymousJoin === false;
  const invalid =
    seats.filter((s) => s.status === "invalid").length +
    (classroom.rosterReviewCount || 0);
  const missing = seats.filter((s) => !s.studentId).length;
  const timezone = classroom.automationSettings?.timezone;
  const grade = gradebookAvailable();
  const points = defaultPoints(classroom);
  const steps = [
    {
      name: "Course",
      done: !!classroom.name,
      detail: classroom.name,
      tab: "details",
    },
    {
      name: "Simulation",
      done: !readiness.blockers && Number.isFinite(classroom.startingCapital),
      detail:
        "Starting capital " +
        classroom.startingCapital?.toLocaleString("en-US", {
          style: "currency",
          currency: "USD",
        }) +
        " · " +
        Object.keys(classroom.operatingDefaults || {}).length +
        " operating defaults",
      tab: "definitions",
    },
    {
      name: "Enrollment",
      done:
        classroom.isActive && classroom.joinPolicy !== "closed" && !shortfall,
      detail:
        (classroom.billingMode === "student_paid"
          ? "Student paid"
          : "Organization paid") +
        " · " +
        pool.floatingAvailable +
        " available organization seats" +
        (shortfall ? " · Possible shortage of " + shortfall : ""),
      tab: "classAccess",
    },
    {
      name: "Roster",
      done: (!needsRoster || seats.length > 0) && !invalid,
      detail:
        seats.length +
        " roster entries · " +
        invalid +
        " to review · " +
        missing +
        " missing student IDs" +
        (!needsRoster ? " · Optional" : ""),
      tab: "classAccess",
    },
    {
      name: "Grading",
      done: !grade || !!classroom.gradingSettings,
      detail: grade
        ? `${points} completion point${points === 1 ? "" : "s"} per new challenge. ` +
          (classroom.gradingSettings ? "Default saved." : "Save the default to confirm.")
        : "Gradebook disabled",
      tab: "details",
    },
    {
      name: "Schedule",
      done: !!(timezone && scheduled),
      detail:
        (timezone || "Choose a timezone") +
        " · " +
        (scheduled?.title || "Schedule the first challenge"),
      tab: "automation",
    },
  ];
  const ready = steps.every((s) => s.done);
  steps.push({
    name: "Launch",
    done: ready && !!classroom.inviteCopiedAt,
    detail: ready
      ? classroom.inviteCopiedAt ? "Invitation link copied." : "Copy the classroom invitation link."
      : "Review outstanding steps before sharing the link.",
    tab: "classAccess",
  });
  return {
    steps,
    ready,
    checks: readiness.checks.filter((c) => c.status === "fail"),
    capital: classroom.startingCapital,
    inviteAllowed: classroom.isActive && classroom.joinPolicy !== "closed",
  };
}
async function handle(req, res) {
  const { classroomId } = req.params,
    organization = req.organization?._id;
  if (
    !mongoose.isObjectIdOrHexString(classroomId) ||
    !mongoose.isObjectIdOrHexString(organization)
  )
    return res.status(400).json({ error: "Invalid classroom ID." });
  try {
    const classroom = await Classroom.validateAdminAccess(
      classroomId,
      req.clerkUser.id,
      organization,
    );
    if (req.method === "POST") {
      await Classroom.updateOne(
        { _id: classroomId, organization },
        { $set: { inviteCopiedAt: new Date(), updatedBy: req.clerkUser.id } },
      );
      classroom.inviteCopiedAt = new Date();
    }
    res
      .set("Cache-Control", "private, no-store")
      .json(await semesterSetup(classroom));
  } catch (e) {
    const code =
      e.message === "Class not found"
        ? 404
        : e.message?.includes("Insufficient permissions")
          ? 403
          : 500;
    res.status(code).json({ error: "Semester setup is unavailable." });
  }
}
module.exports = { semesterSetup, handle };
