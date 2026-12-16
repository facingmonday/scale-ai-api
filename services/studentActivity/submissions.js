const mongoose = require("mongoose");
const {
  authorizeTeacher,
  handleError,
} = require("./challengeActivity.controller");
const Classroom = require("../classroom/classroom.model");
const Enrollment = require("../enrollment/enrollment.model");
const Challenge = require("../challenge/challenge.model");
const Decision = require("../decision/decision.model");
const Event = require("./activityEvent.model");
const Notification = require("../notifications/notifications.model");
const Job = require("../job/job.model");
const { GradeAdjustment, GradeExclusion } = require("../grading/grading.model");
const { gradebookAvailable } = require("../../lib/gradingSettings");
const { evidence } = require("../decision/completion");
const { classroomZone } = require("../../lib/challengeDue");

function revision({ answers = {}, at, action, challengeId, _id }, receipt) {
  return {
    at,
    action,
    source: "student",
    challengeId,
    id: String(_id),
    receipt: receipt ? String(receipt._id) : null,
    delivery: receipt?.status || null,
    answers: {
      variables: answers.variables || {},
      challengeVariableAnswers: answers.challengeVariableAnswers || {},
      labels: answers.labels || {},
    },
  };
}
async function history(
  { classroomId, organizationId, studentId, challengeId, classroom },
  teacher,
) {
  const scope = { organization: organizationId, classroomId };
  const user = { ...scope, userId: studentId };
  if (
    !(await Enrollment.exists({
      ...user,
      role: "member",
      ...(!teacher ? { isRemoved: false } : {}),
    }))
  )
    throw Object.assign(new Error("Student not found"), { statusCode: 404 });
  const challenges = await Challenge.find({
    ...scope,
    week: { $ne: 0 },
    ...(teacher
      ? { _id: challengeId }
      : {
          isPublished: true,
          $or: [{ publishAt: null }, { publishAt: { $lte: new Date() } }],
        }),
  })
    .select(
      "title submissionDeadlineAt closeSubmissionsAt " +
        (teacher ? "+activityHistory" : ""),
    )
    .lean();
  if (teacher && !challenges.length)
    throw Object.assign(new Error("Challenge not found"), { statusCode: 404 });
  const ids = challenges.map((c) => c._id);
  const query = { ...user, challengeId: { $in: ids } };
  const [events, receipts] = await Promise.all([
    Event.find(
      teacher
        ? { ...user, challengeId: { $in: [...ids, null] } }
        : {
            ...query,
            source: "student",
            action: { $in: ["submit", "update"] },
          },
    )
      .select("at action source actor method challengeId answers")
      .sort({ at: 1, _id: 1 })
      .maxTimeMS(10000)
      .lean(),
    Notification.find({
      organization: organizationId,
      "recipient.id": studentId,
      templateSlug: "decision-receipt",
      "decisionReceipt.classroomId": classroomId,
      "decisionReceipt.challengeId": { $in: ids },
      "decisionReceipt.kind": { $in: ["submit", "update"] },
      "decisionReceipt.savedAt": { $type: "date" },
    })
      .select(
        "decisionReceipt status templateData.variables templateData.challengeVariableAnswers templateData.labels",
      )
      .maxTimeMS(10000)
      .lean(),
  ]);
  const linked = new Map(
    receipts
      .filter((r) => r.decisionReceipt.activityEventId)
      .map((r) => [String(r.decisionReceipt.activityEventId), r]),
  );
  const entries = [];
  for (const event of events) {
    if (
      event.source === "student" &&
      ["submit", "update"].includes(event.action)
    ) {
      const saved = revision(event, linked.get(String(event._id)));
      if (teacher) saved.actor = event.actor;
      entries.push(saved);
    } else if (teacher)
      entries.push({
        at: event.at,
        action: event.action,
        actor: event.actor,
        source: event.source,
        method: event.method,
      });
  }
  for (const r of receipts) {
    const receipt = r.decisionReceipt;
    if (!receipt.activityEventId)
      entries.push({
        ...revision(
          {
            _id: r._id,
            answers: r.templateData,
            at: receipt.savedAt,
            action: receipt.kind,
            challengeId: receipt.challengeId,
          },
          r,
        ),
        historical: true,
      });
  }
  const report = { timezone: classroomZone(classroom), entries };
  if (teacher) {
    const challenge = challenges[0],
      grading = gradebookAvailable();
    const [decision, adjustment, exclusion, jobs] = await Promise.all([
      Decision.findOne(query)
        .select("generation.method studentSubmittedAt studentLastSubmittedAt")
        .lean(),
      grading ? GradeAdjustment.findOne(query).select("+history").lean() : null,
      grading
        ? GradeExclusion.findOne({ ...scope, challengeId })
            .select("+history")
            .lean()
        : null,
      Job.find({
        ...query,
        dryRun: { $ne: true },
        purpose: { $ne: "replacement" },
      })
        .select("history.action history.at history.actor")
        .lean(),
    ]);
    report.evidence = evidence(decision);
    report.first = decision?.studentSubmittedAt || null;
    report.latest = decision?.studentLastSubmittedAt || null;
    for (const { at, action, actor, source } of challenge.activityHistory || [])
      entries.push({ at, action, actor, source });
    for (const [action, at] of [
      ["deadline", challenge.submissionDeadlineAt],
      ["scheduled_lock", challenge.closeSubmissionsAt],
    ])
      if (at) entries.push({ action, at, source: "schedule" });
    for (const job of jobs)
      for (const { action, at, actor } of job.history || [])
        if (
          at &&
          [
            "processing_started",
            "processing_completed",
            "processing_failed",
            "retry_queued",
          ].includes(action)
        )
          entries.push({ at, action, actor, source: "automation" });
    for (const change of [
      ...(adjustment?.history || []),
      ...(exclusion?.history || []),
    ]) {
      const { at, actor, mode, points, reason, excluded } = change;
      entries.push({
        action: mode || (excluded ? "excluded" : "included"),
        source: "instructor",
        at,
        actor,
        points,
        reason,
      });
    }
  }
  const titles = new Map(challenges.map((c) => [String(c._id), c.title]));
  for (const entry of entries)
    entry.title = titles.get(String(entry.challengeId)) || challenges[0]?.title;
  entries.sort((a, b) => a.at - b.at);
  return report;
}
async function teacherHistory(req, res) {
  try {
    const options = await authorizeTeacher(req);
    res
      .set("Cache-Control", "private, no-store")
      .json(await history(options, true));
  } catch (e) {
    handleError(res, e);
  }
}
async function mySubmissions(req, res) {
  try {
    const classroomId = req.query.classroomId,
      organizationId = req.organization?._id,
      studentId = req.user?._id;
    if (
      ![classroomId, organizationId, studentId].every(
        mongoose.isObjectIdOrHexString,
      )
    )
      return res.status(400).json({ error: "Invalid classroom or member." });
    const classroom = await Classroom.validateStudentAccess(
      classroomId,
      req.clerkUser.id,
      organizationId,
    );
    res
      .set("Cache-Control", "private, no-store")
      .json(
        await history(
          { classroomId, organizationId, studentId, classroom },
          false,
        ),
      );
  } catch (e) {
    handleError(res, e);
  }
}
module.exports = { teacherHistory, mySubmissions, history };
