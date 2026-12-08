const mongoose = require("mongoose");
const Classroom = require("../classroom/classroom.model");
const Challenge = require("../challenge/challenge.model");
const service = require("./challengeActivity.service");
const tracking = require("./tracking");
const validId = (value) =>
  typeof value === "string" && mongoose.isObjectIdOrHexString(value);

function handleError(res, error) {
  const code =
    error.statusCode ||
    (error.message === "Class not found"
      ? 404
      : /Insufficient permissions|Not enrolled|Member not found/.test(
            error.message,
          )
        ? 403
        : 500);
  if (code === 500)
    console.error("Student challenge activity failed", {
      name: error.name,
      code: error.code,
    });
  return res
    .status(code)
    .json({
      error:
        code === 500
          ? "Challenge activity is temporarily unavailable."
          : error.message,
    });
}
async function authorizeTeacher(req) {
  const { classroomId } = req.query,
    { studentId, challengeId } = req.params;
  const organizationId = req.organization?._id;
  if (
    !validId(classroomId) ||
    !validId(studentId) ||
    !mongoose.isObjectIdOrHexString(organizationId) ||
    (challengeId && !validId(challengeId))
  ) {
    throw service.fail(
      "Valid classroom, student, and challenge IDs are required.",
      400,
    );
  }
  const classroom = await Classroom.validateAdminAccess(
    classroomId,
    req.clerkUser.id,
    organizationId,
  );
  return { classroomId, studentId, challengeId, organizationId, classroom };
}
async function get(req, res) {
  try {
    const options = await authorizeTeacher(req);
    const report = await service.loadReport(options);
    if (options.challengeId) {
      const activity = await require("./studentActivity.service").getActivity({
        ...options,
        includeAudit: true,
        offset: 0,
        limit: 50,
      });
      report.rows[0].timeline = activity.data;
      report.rows[0].hasOlderActivity = activity.hasMore;
    }
    return res.json(
      options.challengeId
        ? { data: report.rows[0], timezone: report.timezone }
        : report,
    );
  } catch (error) {
    return handleError(res, error);
  }
}
async function view(req, res) {
  try {
    if (
      !validId(req.params.challengeId) ||
      !mongoose.isObjectIdOrHexString(req.organization?._id) ||
      !mongoose.isObjectIdOrHexString(req.user?._id)
    ) {
      throw service.fail(
        "Valid challenge and authenticated student are required.",
        400,
      );
    }
    if (Object.keys(req.body || {}).length)
      throw service.fail(
        "This endpoint does not accept activity data from the caller.",
        400,
      );
    const challenge = await Challenge.findOne({
      _id: req.params.challengeId,
      organization: req.organization._id,
    })
      .select("classroomId isPublished publishAt")
      .lean();
    if (!challenge || !Challenge.isVisibleToStudents(challenge))
      throw service.fail("Challenge not found", 404);
    await Classroom.validateStudentAccess(
      challenge.classroomId,
      req.clerkUser.id,
      req.organization._id,
    );
    if (
      !(await require("../enrollment/enrollment.model").exists({
        organization: req.organization._id,
        classroomId: challenge.classroomId,
        userId: req.user._id,
        role: "member",
        isRemoved: false,
      }))
    ) {
      throw service.fail("Student enrollment is required", 403);
    }
    const result = await tracking.recordView(
      {
        organization: req.organization._id,
        classroomId: challenge.classroomId,
        challengeId: challenge._id,
        userId: req.user._id,
      },
      req.clerkUser.id,
    );
    return res.json(result);
  } catch (error) {
    return handleError(res, error);
  }
}
async function reset(req, res) {
  try {
    const context = await authorizeTeacher(req);
    const scope = {
      organization: context.organizationId,
      classroomId: context.classroomId,
    };
    const userId = context.studentId;
    if (
      !(await require("../enrollment/enrollment.model").exists({
        ...scope,
        userId,
        role: "member",
      }))
    )
      throw service.fail("Student is not associated with this classroom", 404);
    const ChallengeModel = require("../challenge/challenge.model");
    const Decision = require("../decision/decision.model");
    const processing = require("../job/lib/challengeProcessing");
    const challenges = await ChallengeModel.find(scope)
      .select("_id")
      .sort({ _id: 1 })
      .lean();
    // Use the same leases as calculation dispatch; never delete an in-flight result's inputs.
    async function locked(index) {
      if (index < challenges.length)
        return processing.withChallengeLock(challenges[index]._id, async () => {
          const current = await ChallengeModel.findOne({
            ...scope,
            _id: challenges[index]._id,
          });
          if (current && (await processing.hasActiveWork(current)))
            throw service.fail(
              "Wait for classroom calculations to finish before resetting decisions.",
              409,
            );
          return locked(index + 1);
        });
      return Decision.db.transaction(async (session) => {
        const decisions = await Decision.find({ ...scope, userId })
          .select("_id")
          .session(session)
          .lean();
        await require("../variableDefinition/variableValue.model").deleteMany(
          {
            ...scope,
            appliesTo: "decision",
            ownerId: { $in: decisions.map((d) => d._id) },
          },
          { session },
        );
        await require("../ledger/ledger.model").deleteMany(
          { ...scope, userId, challengeId: { $ne: null } },
          { session },
        );
        await Decision.deleteMany({ ...scope, userId }, { session });
        await require("./challengeView.model").deleteMany(
          { ...scope, userId },
          { session },
        );
        await require("./activityEvent.model").create(
          [
            {
              ...scope,
              userId,
              key: `reset:${require("node:crypto").randomUUID()}`,
              action: "decisions_reset",
              at: new Date(),
              actor: req.clerkUser.id,
              source: "instructor",
              createdBy: req.clerkUser.id,
              updatedBy: req.clerkUser.id,
            },
          ],
          { session },
        );
        return decisions.length;
      });
    }
    return res.json({ success: true, deleted: await locked(0) });
  } catch (error) {
    return handleError(res, error);
  }
}
module.exports = { get, view, reset, authorizeTeacher, handleError };
