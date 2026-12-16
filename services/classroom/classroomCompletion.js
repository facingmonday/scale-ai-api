const { dueAt } = require("../../lib/challengeDue");
const mongoose = require("mongoose");
const Classroom = require("./classroom.model");
const Enrollment = require("../enrollment/enrollment.model");
const Challenge = require("../challenge/challenge.model");
const Decision = require("../decision/decision.model");
const { completion } = require("../decision/completion");

const counts = () => ({ completed: 0, missed: 0, outstanding: 0 });
const category = {
  COMPLETED: "completed",
  NOT_COMPLETED: "missed",
  PENDING: "outstanding",
  OVERDUE: "outstanding",
};

async function report({
  classroomId,
  organizationId,
  details = false,
  now = new Date(),
}) {
  const scope = { classroomId, organization: organizationId };
  const roster = Enrollment.find({
    ...scope,
    role: "member",
    isRemoved: false,
  }).select("userId studentId joinedAt createdDate");
  if (details)
    roster.populate({
      path: "userId",
      select: "firstName lastName",
      transform: (member, id) => member || { _id: id },
    });
  const [enrollments, published] = await Promise.all([
    roster.lean(),
    Challenge.find({
      ...scope,
      week: { $ne: 0 },
      isPublished: true,
      $or: [{ publishAt: null }, { publishAt: { $lte: now } }],
    })
      .select(
        "title week isPublished publishAt isClosed isLockedForStudents submissionDeadlineAt closeSubmissionsAt",
      )
      .sort({ week: -1, _id: -1 })
      .lean(),
  ]);
  const challenges = published.map((c) => ({
    id: String(c._id),
    title: c.title,
    dueAt: dueAt(c),
    ...counts(),
  }));
  const totals = { ...counts(), studentsMissing: 0 };
  const students = [];
  // Only accepted student submissions matter here. Keep simulation content out of the report.
  for (let offset = 0; offset < enrollments.length; offset += 200) {
    const batch = enrollments.slice(offset, offset + 200);
    const evidence = published.length
      ? await Decision.find({
          ...scope,
          userId: { $in: batch.map((s) => s.userId._id) },
          challengeId: { $in: published.map((c) => c._id) },
          ...require("../decision/completion").submittedQuery,
        })
          .select("userId challengeId studentSubmittedAt studentLastSubmittedAt generation.method")
          .lean()
      : [];
    const byPair = new Map(
      evidence.map((d) => [String(d.userId) + ":" + String(d.challengeId), d]),
    );
    for (const student of batch) {
      const member = student.userId;
      const row = { id: String(member._id), ...counts() };
      if (details) {
        row.name =
          [member.lastName, member.firstName].filter(Boolean).join(", ") ||
          "Unnamed student";
        row.studentNumber = student.studentId || "";
        row.statuses = [];
      }
      published.forEach((challenge, i) => {
        const decision = byPair.get(row.id + ":" + challenges[i].id);
        const { completionStatus } = completion(
          challenge,
          decision,
          student,
          now,
        );
        if (details) row.statuses.push(completionStatus);
        const key = category[completionStatus];
        if (!key) return;
        row[key]++;
        challenges[i][key]++;
        totals[key]++;
      });
      if (row.missed) totals.studentsMissing++;
      students.push(row);
    }
  }
  return { classroomId: String(classroomId), totals, challenges, students };
}

async function getCompletion(req, res) {
  const { classroomId } = req.params;
  const organizationId = req.organization?._id;
  if (
    !mongoose.isObjectIdOrHexString(classroomId) ||
    !mongoose.isObjectIdOrHexString(organizationId)
  )
    return res.status(400).json({ error: "A valid classroom is required." });
  try {
    await Classroom.validateAdminAccess(
      classroomId,
      req.clerkUser.id,
      organizationId,
    );
    return res.json(
      await report({
        classroomId,
        organizationId,
        details: req.query.details === "true",
      }),
    );
  } catch (error) {
    if (error.message === "Class not found")
      return res.status(404).json({ error: "Class not found" });
    if (error.message?.includes("Insufficient permissions"))
      return res.status(403).json({ error: "Classroom access denied." });
    console.error("Classroom completion report failed", error.message);
    return res
      .status(500)
      .json({ error: "Could not load challenge completion." });
  }
}
module.exports = { report, getCompletion };
