const Challenge = require("./challenge.model");
const Outcome = require("../outcome/outcome.model");
const Classroom = require("../classroom/classroom.model");
const Enrollment = require("../enrollment/enrollment.model");
const Decision = require("../decision/decision.model");
const JobService = require("../job/lib/jobService");
const LedgerEntry = require("../ledger/ledger.model");
const SimulationBatch = require("../job/simulationBatch.model");
const SimulationJob = require("../job/job.model");
const LedgerCompletionEvent = require("../job/ledgerCompletionEvent.model");
const MetricDefinition = require("../metricDefinition/metricDefinition.model");
const VariableDefinition = require("../variableDefinition/variableDefinition.model");
const {
  serializeStudentLedgerEntry,
} = require("../ledger/studentResultSerializer");
const challengeAiService = require("./lib/challengeAiService");
const challengeDebriefService = require("./lib/challengeDebriefService");
const challengePreviewService = require("./lib/challengePreviewService");
const classroomReadinessService = require("../classroom/classroomReadiness.service");
const { queues, ensureQueueReady } = require("../../lib/queues");

const SCHEDULE_FIELDS = [
  "publishAt",
  "publishMode",
  "submissionDeadlineAt",
  "closeSubmissionsAt",
  "processAt",
  "feedbackReleaseAt",
  "feedbackReleaseMode",
  "allowLateSubmissions",
  "lateSubmissionPolicy",
  "automationMode",
  "missingSubmissionPolicy",
  "punishAbsentStudents",
];

function sendReadinessError(res, error) {
  if (error?.code !== "CLASSROOM_READINESS_BLOCKED") return false;
  res.status(409).json({
    error: error.message,
    code: error.code,
    readiness: error.readiness,
  });
  return true;
}

function parseOptionalDate(value, fieldName) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    const error = new Error(`${fieldName} must be a valid date`);
    error.statusCode = 400;
    throw error;
  }
  return parsed;
}

function normalizeScheduleInput(body) {
  const schedule = {};

  if (body.publishAt !== undefined) {
    schedule.publishAt = parseOptionalDate(body.publishAt, "publishAt");
  }
  if (body.publishMode !== undefined) {
    schedule.publishMode = body.publishMode || "MANUAL";
  }
  if (schedule.publishMode === "MANUAL") {
    schedule.publishAt = null;
  }
  if (body.submissionDeadlineAt !== undefined) {
    schedule.submissionDeadlineAt = parseOptionalDate(
      body.submissionDeadlineAt,
      "submissionDeadlineAt",
    );
  }
  if (body.closeSubmissionsAt !== undefined) {
    schedule.closeSubmissionsAt = parseOptionalDate(
      body.closeSubmissionsAt,
      "closeSubmissionsAt",
    );
  }
  if (body.processAt !== undefined) {
    schedule.processAt = parseOptionalDate(body.processAt, "processAt");
  }
  if (body.feedbackReleaseAt !== undefined) {
    schedule.feedbackReleaseAt = parseOptionalDate(
      body.feedbackReleaseAt,
      "feedbackReleaseAt",
    );
  }
  if (body.feedbackReleaseMode !== undefined) {
    schedule.feedbackReleaseMode = body.feedbackReleaseMode || "IMMEDIATE";
  }
  if (body.allowLateSubmissions !== undefined) {
    schedule.allowLateSubmissions = !!body.allowLateSubmissions;
  }
  if (body.lateSubmissionPolicy !== undefined) {
    schedule.lateSubmissionPolicy = body.lateSubmissionPolicy;
  }
  if (body.automationMode !== undefined) {
    schedule.automationMode = body.automationMode || "FULL";
  }
  if (body.missingSubmissionPolicy !== undefined) {
    schedule.missingSubmissionPolicy = body.missingSubmissionPolicy || "SKIP";
  }
  if (body.punishAbsentStudents !== undefined) {
    schedule.punishAbsentStudents = body.punishAbsentStudents || "none";
  }

  const publishAt =
    schedule.publishAt !== undefined ? schedule.publishAt : body.publishAt;
  const submissionDeadlineAt =
    schedule.submissionDeadlineAt !== undefined
      ? schedule.submissionDeadlineAt
      : body.submissionDeadlineAt;
  const closeSubmissionsAt =
    schedule.closeSubmissionsAt !== undefined
      ? schedule.closeSubmissionsAt
      : body.closeSubmissionsAt;
  const processAt =
    schedule.processAt !== undefined ? schedule.processAt : body.processAt;

  if (
    publishAt &&
    submissionDeadlineAt &&
    new Date(submissionDeadlineAt).getTime() < new Date(publishAt).getTime()
  ) {
    const error = new Error(
      "submissionDeadlineAt must be at or after publishAt",
    );
    error.statusCode = 400;
    throw error;
  }

  if (
    closeSubmissionsAt &&
    processAt &&
    new Date(processAt).getTime() < new Date(closeSubmissionsAt).getTime()
  ) {
    const error = new Error(
      "processAt must be at or after closeSubmissionsAt"
    );
    error.statusCode = 400;
    throw error;
  }

  return schedule;
}

function validateOpeningSchedule(publishMode, publishAt) {
  if (publishMode === "SCHEDULED" && !publishAt) {
    const error = new Error("publishAt is required for scheduled opening");
    error.statusCode = 400;
    throw error;
  }
}

function sameInstant(left, right) {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return new Date(left).getTime() === new Date(right).getTime();
}

function nextAutomationStatus(challenge, scheduleUpdates = {}) {
  if (challenge.isClosed) {
    return challenge.feedbackReleaseMode === "IMMEDIATE"
      ? "feedbackReleased"
      : "processed";
  }
  if (challenge.isPublished) {
    return challenge.isLockedForStudents
      ? "submissionsClosed"
      : "acceptingSubmissions";
  }

  const publishMode =
    scheduleUpdates.publishMode !== undefined
      ? scheduleUpdates.publishMode
      : Challenge.getPublishMode(challenge);
  const publishAt =
    scheduleUpdates.publishAt !== undefined
      ? scheduleUpdates.publishAt
      : challenge.publishAt;
  return publishMode === "SCHEDULED" && publishAt ? "SCHEDULED" : "UNSCHEDULED";
}

function isChallengeCalculationComplete(challenge) {
  return (
    ["processed", "feedbackReleased", "COMPLETED"].includes(
      challenge?.automationStatus,
    ) || !!challenge?.automatedProcessedAt
  );
}

const { canStudentViewResults } = require("../ledger/studentResultAccess");

/**
 * Get all challenges
 * GET /api/admin/challenges
 */
exports.getScenarios = async function (req, res) {
  try {
    const classroomId = req.query.classroomId;
    await Classroom.validateAdminAccess(classroomId,req.clerkUser.id,req.organization._id);
    const challenges = await Challenge.find({ organization:req.organization._id, classroomId, week: { $ne: 0 } });
    res.status(200).json({
      success: true,
      data: challenges,
    });
  } catch (error) {
    if(error.statusCode) return res.status(error.statusCode).json({error:error.message});
    console.error("Error getting challenges:", error);
    res.status(500).json({ error: error.message });
  }
};

/** Get challenge by id */
exports.getScenarioById = async function (req, res) {
  try {
    const { id } = req.params;
    const organizationId = req.organization?._id;

    // Use static method which handles variable loading
    const challenge = await Challenge.getScenarioById(id, organizationId, {
      includeTeacherDebrief: true,
    });

    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    await Classroom.validateAdminAccess(challenge.classroomId,req.clerkUser.id,organizationId);
    // If a challenge is closed, we need to return stats for the challenge
    const hasNonTerminalJobs = challenge.isClosed
      ? await SimulationJob.exists({
          challengeId: challenge._id,
          status: { $in: ["pending", "running"] },
        })
      : false;
    if (
      challenge.isClosed &&
      !hasNonTerminalJobs &&
      isChallengeCalculationComplete(challenge)
    ) {
      // This includes stats for the challenge
      const stats = await Challenge.getStatsForScenario(challenge._id);
      challenge.stats = stats;
    } else if (challenge.isPublished) {
      const { totalEnrolled, submittedCount, missingCount } =
        await require("../decision/completion").participation(challenge);
      challenge.participation = { totalEnrolled, submittedCount, missingCount };
    }

    res.status(200).json({ success: true, data: challenge });
  } catch (error) {
    if(error.statusCode) return res.status(error.statusCode).json({error:error.message});
    console.error("Error getting challenge by id:", error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Create challenge
 * POST /api/admin/challenge
 */
exports.createScenario = async function (req, res) {
  try {
    const { classroomId, title, description, variables, imageUrl } = req.body;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;
    const scheduleInput = normalizeScheduleInput(req.body);

    // Validate required fields
    if (!classroomId) {
      return res.status(400).json({ error: "classroomId is required" });
    }
    if (!title) {
      return res.status(400).json({ error: "title is required" });
    }

    // Verify admin access
    const classroom = await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    const createAutomationMode = scheduleInput.automationMode || "FULL";
    const createPublishMode =
      scheduleInput.publishMode ||
      (scheduleInput.publishAt ? "SCHEDULED" : "MANUAL");
    validateOpeningSchedule(createPublishMode, scheduleInput.publishAt);
    if (createPublishMode === "MANUAL") {
      scheduleInput.publishAt = null;
    }
    if (
      createAutomationMode === "MANUAL" &&
      scheduleInput.feedbackReleaseMode === "DELAYED"
    ) {
      scheduleInput.feedbackReleaseMode = "MANUAL";
    }

    require("../classroom/lifecycle").warnSchedule(
      classroom,
      scheduleInput,
      req.body.confirmClosureAt,
    );
    // Create challenge using static method
    const challenge = await Challenge.createScenario(
      classroomId,
      {
        title,
        pointsPossible: req.body.pointsPossible,
        description,
        variables,
        imageUrl,
        ...scheduleInput,
        ...require("./lib/processingSettings").validateProcessingSettings(
          req.body,
        ),
        publishMode: createPublishMode,
        automationMode: createAutomationMode,
        automationStatus:
          createPublishMode === "SCHEDULED" ? "SCHEDULED" : "UNSCHEDULED",
      },
      organizationId,
      clerkUserId,
      { classroom },
    );

    // Trigger challenge created tasks asynchronously (do not block the response)
    const AutomationTask = require("../ai/automationTask.model");
    AutomationTask.trigger("AFTER_CHALLENGE_CREATED", {
      classroomId: challenge.classroomId,
      challengeId: challenge._id,
      organizationId,
      clerkUserId,
    }).catch((err) => {
      console.error("Error triggering AFTER_CHALLENGE_CREATED tasks:", err);
    });

    res.status(201).json({
      success: true,
      message: "Challenge created successfully",
      data: challenge,
    });
  } catch (error) {
    if (error.code === "SCHEDULE_CONFLICT")
      return res
        .status(409)
        .json({ code: error.code, error: error.message, details: error.details });
    console.error("Error creating challenge:", error);
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    if (error.message.includes("Invalid challenge variables")) {
      return res.status(400).json({ error: error.message });
    }
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    if (error.name === "ValidationError") {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Create a complete challenge from instructor source text.
 * POST /v1/admin/challenges/ai
 */
exports.createScenarioWithAI = async function (req, res) {
  try {
    const { classroomId, prompt, timeZone } = req.body;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    if (!classroomId) {
      return res.status(400).json({ error: "classroomId is required" });
    }

    const classroom = await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    const challenge = await challengeAiService.createChallengeFromPrompt({
      classroomId,
      ...(classroom ? { classroom } : {}),
      ...(req.body.pointsPossible !== undefined ? { pointsPossible: req.body.pointsPossible } : {}),
      prompt,
      timeZone,
      organizationId,
      clerkUserId,
    });

    const AutomationTask = require("../ai/automationTask.model");
    AutomationTask.trigger("AFTER_CHALLENGE_CREATED", {
      classroomId: challenge.classroomId,
      challengeId: challenge._id,
      organizationId,
      clerkUserId,
    }).catch((err) => {
      console.error("Error triggering AFTER_CHALLENGE_CREATED tasks:", err);
    });

    res.status(201).json({
      success: true,
      message: "Challenge created with AI successfully",
      data: challenge,
    });
  } catch (error) {
    console.error("Error creating challenge with AI:", error);
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    if (error.name === "ValidationError") {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({
      error: "Unable to create the generated challenge. Please try again.",
    });
  }
};

/**
 * Update challenge
 * PUT /api/admin/challenges/:challengeId
 */
exports.updateScenario = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Find challenge (get Mongoose document, not plain object)
    const query = { _id: challengeId };
    if (organizationId) {
      query.organization = organizationId;
    }
    const challenge = await Challenge.findOne(query);

    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    // Verify admin access
    const editingRoom = await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId,
    );

    if (req.body.pointsPossible !== undefined || req.body.grading !== undefined) {
      return res.status(400).json({ error: "Challenge point values freeze at creation and cannot be changed." });
    }

    // Check if can be edited
    if (!challenge.canEdit()) {
      return res.status(400).json({
        error:
          "Challenge cannot be edited after it has been published and closed",
      });
    }

    const scheduleInput = normalizeScheduleInput({
      ...req.body,
      publishAt:
        req.body.publishAt !== undefined
          ? req.body.publishAt
          : challenge.publishAt,
      submissionDeadlineAt:
        req.body.submissionDeadlineAt !== undefined
          ? req.body.submissionDeadlineAt
          : challenge.submissionDeadlineAt,
      closeSubmissionsAt:
        req.body.closeSubmissionsAt !== undefined
          ? req.body.closeSubmissionsAt
          : challenge.closeSubmissionsAt,
      processAt:
        req.body.processAt !== undefined
          ? req.body.processAt
          : challenge.processAt,
    });
    const currentPublishMode = Challenge.getPublishMode(challenge);
    const effectivePublishMode =
      scheduleInput.publishMode !== undefined
        ? scheduleInput.publishMode
        : req.body.publishAt !== undefined
          ? scheduleInput.publishAt
            ? "SCHEDULED"
            : "MANUAL"
          : currentPublishMode;
    const effectiveAutomationMode =
      scheduleInput.automationMode !== undefined
        ? scheduleInput.automationMode
        : challenge.automationMode;
    const effectivePublishAt =
      scheduleInput.publishAt !== undefined
        ? scheduleInput.publishAt
        : challenge.publishAt;
    validateOpeningSchedule(effectivePublishMode, effectivePublishAt);
    if (
      ["publishAt", "submissionDeadlineAt", "closeSubmissionsAt"].some(
        (k) => req.body[k] !== undefined && !sameInstant(scheduleInput[k], challenge[k]),
      )
    ) {
      require("../classroom/lifecycle").warnSchedule(
        editingRoom,
        scheduleInput,
        req.body.confirmClosureAt,
      );
    }

    if (
      challenge.isPublished &&
      ((req.body.publishMode !== undefined &&
        effectivePublishMode !== currentPublishMode) ||
        (req.body.publishAt !== undefined &&
          !sameInstant(effectivePublishAt, challenge.publishAt)))
    ) {
      return res.status(400).json({
        error:
          "Challenge opening method and start date cannot be changed after opening. Unpublish the challenge first.",
      });
    }

    // Update allowed fields (excluding variables)
    const allowedFields = ["title", "description", "imageUrl"];
    allowedFields.forEach((field) => {
      if (req.body[field] !== undefined) {
        challenge[field] = req.body[field] || null;
      }
    });

    Object.entries(scheduleInput).forEach(([field, value]) => {
      if (req.body[field] !== undefined) {
        challenge[field] = value;
      }
    });
    if (
      challenge.skippedOpeningAt &&
      (challenge.isModified("publishAt") || effectivePublishMode !== currentPublishMode)
    ) {
      challenge.skippedOpeningAt = undefined;
    }
    challenge.publishMode = effectivePublishMode;
    if (effectivePublishMode === "MANUAL") {
      challenge.publishAt = null;
    }
    if (
      effectiveAutomationMode === "MANUAL" &&
      challenge.feedbackReleaseMode === "DELAYED"
    ) {
      challenge.feedbackReleaseMode = "MANUAL";
    }

    if (SCHEDULE_FIELDS.some((field) => req.body[field] !== undefined)) {
      challenge.automationStatus = nextAutomationStatus(
        challenge,
        scheduleInput,
      );
      challenge.automationError = null;
    }

    // Update variables if provided
    if (req.body.variables !== undefined) {
      await challenge.updateVariables(
        req.body.variables,
        organizationId,
        clerkUserId,
      );
    }

    challenge.updatedBy = clerkUserId;
    await challenge.save();

    // Reload variables to ensure they're in the cache
    await challenge._loadVariables();

    // Convert to object with variables included
    const updatedScenario = challenge.toObject();

    res.json({
      success: true,
      message: "Challenge updated successfully",
      data: updatedScenario,
    });
  } catch (error) {
    if (error.code === "SCHEDULE_CONFLICT")
      return res
        .status(409)
        .json({ code: error.code, error: error.message, details: error.details });
    console.error("Error updating challenge:", error);
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    if (error.name === "ValidationError") {
      return res.status(400).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Publish challenge
 * POST /api/admin/challenges/:challengeId/publish
 */
exports.publishScenario = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Find challenge as Mongoose document (needed for instance methods)
    const challenge = await Challenge.findOne({
      _id: challengeId,
      organization: organizationId,
    });

    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    // Verify admin access
    await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId,
    );

    // Pre-publish validation: Check if challenge can be published
    if (challenge.isPublished) {
      return res.status(400).json({
        error: "Challenge is already published",
      });
    }

    if (challenge.isClosed) {
      return res.status(400).json({
        error: "Cannot publish a closed challenge",
      });
    }

    const publishMode = Challenge.getPublishMode(challenge);
    validateOpeningSchedule(publishMode, challenge.publishAt);
    const opensImmediately =
      publishMode === "MANUAL" || Challenge.hasStarted(challenge);

    // Future challenges may be scheduled while another challenge is active.
    if (opensImmediately) {
      const activeScenario = await Challenge.getActiveScenario(
        challenge.classroomId,
      );
      if (
        activeScenario &&
        activeScenario._id.toString() !== challenge._id.toString()
      ) {
        return res.status(400).json({
          error: `Another challenge is already active ("${activeScenario.title}"). Please unpublish or close the active challenge before publishing a new one.`,
          activeScenarioId: activeScenario._id,
          activeScenarioTitle: activeScenario.title,
        });
      }
    }

    // Publish challenge
    await challenge.publish(clerkUserId);

    // Auto-generate decisions for all enrolled students (optional)
    let autoSubmissionResult = null;
    const autoEnabled = String(
      process.env.AUTO_GENERATE_SUBMISSIONS_ON_PUBLISH ?? "false",
    ).toLowerCase();
    if (opensImmediately && autoEnabled === "true") {
      try {
        autoSubmissionResult = await Decision.autoCreateDecisionsForChallenge({
          challengeId: challenge._id,
          organizationId,
          clerkUserId,
          options: {
            model: process.env.AUTO_SUBMISSION_MODEL || "gpt-4o-mini",
            concurrency: Number(process.env.AUTO_SUBMISSION_CONCURRENCY || 10),
          },
        });
      } catch (e) {
        // Don't fail publish; return error details for visibility
        autoSubmissionResult = {
          skipped: false,
          error: e?.message || String(e),
        };
      }
    }

    res.json({
      success: true,
      message: opensImmediately
        ? "Challenge published successfully"
        : "Challenge scheduled successfully",
      data: challenge,
      autoSubmissionResult,
    });
  } catch (error) {
    console.error("Error publishing challenge:", error);
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    if (error.message.includes("already published")) {
      return res.status(400).json({ error: error.message });
    }
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Unpublish challenge
 * POST /api/admin/challenges/:challengeId/unpublish
 */
exports.unpublishScenario = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Find challenge as Mongoose document (needed for instance methods)
    const challenge = await Challenge.findOne({
      _id: challengeId,
      organization: organizationId,
    });

    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    // Verify admin access
    await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId,
    );

    // Check if challenge is published
    if (!challenge.isPublished) {
      return res.status(400).json({
        error: "Challenge is not published",
      });
    }

    // Check if challenge is closed
    if (challenge.isClosed) {
      return res.status(400).json({
        error: "Cannot unpublish a closed challenge",
      });
    }

    // Unpublish challenge
    await challenge.unpublish(clerkUserId);

    res.json({
      success: true,
      message: "Challenge unpublished successfully",
      data: challenge,
    });
  } catch (error) {
    console.error("Error unpublishing challenge:", error);
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Preview synthetic outcomes for the shared classroom baseline without writing jobs,
 * decisions, ledger entries, notifications, or feedback.
 */
exports.previewScenario = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Find challenge
    const challenge = await Challenge.getScenarioById(
      challengeId,
      organizationId,
    );

    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    // Verify admin access
    await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId,
    );

    await classroomReadinessService.assertClassroomReady({
      classroomId: challenge.classroomId,
      organizationId,
      challengeId,
      operation: "preview",
    });

    const preview = await challengePreviewService.runChallengePreview({
      challengeId,
      organizationId,
      targets: req.body?.targets,
    });

    const allCasesFailed = preview.completedCases === 0;
    res.status(allCasesFailed ? 502 : 200).json({
      success: !allCasesFailed,
      message: allCasesFailed
        ? "Every requested preview case failed"
        : "Preview completed",
      ...(allCasesFailed
        ? { error: "Every requested preview case failed" }
        : {}),
      data: preview,
    });
  } catch (error) {
    console.error("Error previewing challenge:", error);
    if (sendReadinessError(res, error)) return;
    if (error.statusCode)
      return res.status(error.statusCode).json({ error: error.message });
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        error: error.message,
        ...(error.code ? { code: error.code } : {}),
        ...(error.checks ? { checks: error.checks } : {}),
      });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Rerun challenge (placeholder)
 * POST /api/admin/challenges/:challengeId/rerun
 */
exports.rerunScenario = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Fetch a document so the lifecycle can return to processing before jobs
    // are recreated.
    const challenge = await Challenge.findOne({
      _id: challengeId,
      organization: organizationId,
    });

    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    // Verify admin access
    await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId,
    );

    await classroomReadinessService.assertClassroomReady({
      classroomId: challenge.classroomId,
      organizationId,
      challengeId,
      operation: "rerun",
    });

    // Get outcome
    const outcome = await Outcome.getOutcomeByScenario(challengeId);

    if (!outcome) {
      return res.status(400).json({
        error: "Challenge outcome must be set before rerunning",
      });
    }

    const jobs = await require("../job/lib/challengeProcessing").startChallenge(
      {
        challengeId,
        organizationId,
        clerkUserId,
        rerun: true,
      },
    );

    res.json({
      success: true,
      message:
        "Challenge rerun initiated. Jobs created and queued for processing.",
      data: {
        challenge: await Challenge.findOne({
          _id: challengeId,
          organization: organizationId,
        }),
        jobsCreated: jobs.length,
      },
    });
  } catch (error) {
    console.error("Error rerunning challenge:", error);
    if (sendReadinessError(res, error)) return;
    if (error.statusCode)
      return res.status(error.statusCode).json({ error: error.message });
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Cancel any in-progress OpenAI batch, reset jobs, and rerun challenge outcome.
 * POST /api/admin/challenges/:challengeId/cancel-batch-and-rerun
 */
exports.cancelBatchAndRerunScenario = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Fetch a Mongoose document so the existing close() lifecycle method can
    // reconcile challenges left open/FAILED by an earlier processing error.
    const challenge = await Challenge.findOne({
      _id: challengeId,
      organization: organizationId,
    });

    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    // Verify admin access
    await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId,
    );

    await classroomReadinessService.assertClassroomReady({
      classroomId: challenge.classroomId,
      organizationId,
      challengeId,
      operation: "rerun",
      ignoreCheckKeys: ["in_progress_jobs"],
    });

    // Get outcome (required for rerun)
    const outcome = await Outcome.getOutcomeByScenario(challengeId);

    if (!outcome) {
      return res.status(400).json({
        error: "Challenge outcome must be set before rerunning",
      });
    }

    const previousBatch =
      await SimulationBatch.findInProgressByScenario(challengeId);
    const jobs = await require("../job/lib/challengeProcessing").startChallenge(
      {
        challengeId,
        organizationId,
        clerkUserId,
        rerun: true,
        cancelBatch: true,
        replacementSettings: req.body,
      },
    );
    const batchCancelled = !!previousBatch;
    const openaiBatchId = previousBatch?.openaiBatchId || null;

    res.json({
      success: true,
      message: "Batch cancelled and challenge rerun initiated.",
      data: {
        batchCancelled,
        openaiBatchId,
        jobsCreated: jobs.length,
        challenge: await Challenge.findOne({
          _id: challengeId,
          organization: organizationId,
        }),
      },
    });
  } catch (error) {
    console.error("Error in cancel-batch-and-rerun:", error);
    if (sendReadinessError(res, error)) return;
    if (error.statusCode)
      return res.status(error.statusCode).json({ error: error.message });
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

async function removeChallengeQueueJobs(queue, predicate) {
  await ensureQueueReady(queue, "challenge recovery");
  const jobs = await queue.getJobs([
    "waiting",
    "active",
    "delayed",
    "paused",
    "failed",
  ]);
  let removed = 0;
  let active = 0;
  for (const job of jobs) {
    if (!predicate(job)) continue;
    const state = await job.getState();
    if (state === "active") {
      active += 1;
      await job.discard();
      continue;
    }
    await job.remove();
    removed += 1;
  }
  return { removed, active };
}

/**
 * Stop calculation work for one challenge, discard premature results, reset
 * decisions, and reopen submissions with a corrected future schedule.
 * POST /api/admin/challenges/:challengeId/stop-calculation-and-reopen
 */
exports.stopCalculationAndReopenScenario = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;
    const closeSubmissionsAt = parseOptionalDate(
      req.body.closeSubmissionsAt,
      "closeSubmissionsAt"
    );
    const processAt = parseOptionalDate(req.body.processAt, "processAt");

    if (!closeSubmissionsAt || !processAt) {
      return res.status(400).json({
        error: "closeSubmissionsAt and processAt are required",
      });
    }
    if (closeSubmissionsAt.getTime() <= Date.now()) {
      return res.status(400).json({
        error: "closeSubmissionsAt must be in the future when reopening",
      });
    }
    if (processAt.getTime() < closeSubmissionsAt.getTime()) {
      return res.status(400).json({
        error: "processAt must be at or after closeSubmissionsAt",
      });
    }

    const challenge = await Challenge.findOne({
      _id: challengeId,
      organization: organizationId,
    });
    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId
    );

    const activeAutomationStatuses = new Set([
      "queuedforprocessing",
      "processing",
    ]);
    const hasNonTerminalJobs = await SimulationJob.exists({
      challengeId,
      organization: organizationId,
      status: { $in: ["pending", "running"] },
    });
    const calculationWasActive =
      activeAutomationStatuses.has(
        String(challenge.automationStatus || "").toLowerCase()
      ) ||
      !!hasNonTerminalJobs;

    // Persist the cancellation tombstone first. If any cleanup step fails, the
    // challenge stays locked and visibly blocked instead of reopening while
    // stale workers are still active.
    challenge.calculationCancelledAt = new Date();
    challenge.automationStatus = "BLOCKED";
    challenge.automationError = "Stopping calculation and removing results";
    challenge.automationLastCheckedAt = new Date();
    challenge.updatedBy = clerkUserId;
    await challenge.save();

    const jobCancellation = calculationWasActive
      ? await JobService.cancelJobsForScenario(challengeId, organizationId)
      : await JobService.invalidateJobsForScenario(challengeId, organizationId);
    const batchCancellation = calculationWasActive
      ? await SimulationBatch.cancelInProgressBatchForScenario(
          challengeId,
          organizationId
        )
      : { cancelled: false };

    let outcomeQueue = { removed: 0, active: 0 };
    let batchQueue = { removed: 0, active: 0 };
    if (calculationWasActive) {
      outcomeQueue = await removeChallengeQueueJobs(
        queues.outcomeProcessing,
        (job) => String(job.data?.challengeId || "") === String(challengeId)
      );
      const batchIds = await SimulationBatch.find({
        challengeId,
        organization: organizationId,
      })
        .select("_id")
        .lean();
      const batchIdSet = new Set(batchIds.map((batch) => String(batch._id)));
      batchQueue = await removeChallengeQueueJobs(
        queues.simulationBatch,
        (job) =>
          String(job.data?.challengeId || "") === String(challengeId) ||
          batchIdSet.has(String(job.data?.simulationBatchId || ""))
      );
    }
    const completionEvents = await LedgerCompletionEvent.find({
      challengeId,
      organization: organizationId,
    })
      .select("_id")
      .lean();
    const completionEventIdSet = new Set(
      completionEvents.map((event) => String(event._id))
    );
    const completionQueue = await removeChallengeQueueJobs(
      queues.automationTask,
      (job) => completionEventIdSet.has(String(job.data?.eventId || ""))
    );

    const [ledgerCleanup, completionCleanup, decisionReset] = await Promise.all([
      LedgerEntry.deleteMany({ challengeId, organization: organizationId }),
      LedgerCompletionEvent.deleteMany({
        challengeId,
        organization: organizationId,
      }),
      Decision.updateMany(
        { challengeId, organization: organizationId },
        {
          $set: {
            processingStatus: "pending",
            ledgerEntryId: null,
            jobs: [],
          },
        }
      ),
      challengeDebriefService.resetChallengeDebriefForRerun({
        challengeId,
        organizationId,
      }),
    ]);

    challenge.isClosed = false;
    challenge.isLockedForStudents = false;
    challenge.isFeedbackReleased = false;
    challenge.automatedProcessedAt = null;
    challenge.processingRun = undefined;
    challenge.closeSubmissionsAt = closeSubmissionsAt;
    challenge.processAt = processAt;
    challenge.automationStatus = challenge.isPublished
      ? "acceptingSubmissions"
      : "UNSCHEDULED";
    challenge.automationError = null;
    challenge.automationLastCheckedAt = new Date();
    await challenge.save();

    res.json({
      success: true,
      message: calculationWasActive
        ? "Calculation stopped and challenge reopened."
        : "Results reset and challenge reopened.",
      data: {
        challenge,
        calculationWasActive,
        cancelledBatch: batchCancellation.cancelled,
        jobs: jobCancellation,
        queues: {
          outcome: outcomeQueue,
          batch: batchQueue,
          completion: completionQueue,
        },
        ledgerEntriesRemoved: ledgerCleanup.deletedCount || 0,
        completionEventsRemoved: completionCleanup.deletedCount || 0,
        decisionsReset: decisionReset.modifiedCount || 0,
      },
    });
  } catch (error) {
    console.error("Error stopping calculation and reopening challenge:", error);
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    if (error.message?.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get current challenge (student-facing)
 * GET /api/student/challenge/current
 */
exports.getCurrentScenario = async function (req, res) {
  try {
    const { classroomId } = req.query;
    const member = req.user;

    if (!classroomId) {
      return res
        .status(400)
        .json({ error: "classroomId query parameter is required" });
    }

    // Verify enrollment
    const isEnrolled = await Enrollment.findByClassAndUser(classroomId, member._id);

    if (!isEnrolled) {
      return res.status(403).json({
        error: "Not enrolled in this class",
      });
    }

    const challenge = await Challenge.getActiveScenario(classroomId);

    if (!challenge) {
      // Treat "no current challenge" as an empty state, not an error
      return res.status(200).json({ success: true, data: null });
    }

    // Scheduled challenges remain invisible until their configured start.
    if (!Challenge.isVisibleToStudents(challenge)) {
      // Treat "no current challenge" as an empty state, not an error
      return res.status(200).json({ success: true, data: null });
    }

    // Get decision status for this student
    const decision = await Decision.getSubmission(
      classroomId,
      challenge._id,
      member._id,
    );

    const submissionStatus = require("../decision/completion").submissionStatus(challenge, decision, isEnrolled);

    res.json({
      success: true,
      data: {
        challenge: {
          id: challenge._id,
          title: challenge.title,
          description: challenge.description,
          variables: challenge.variables,
          isPublished: challenge.isPublished,
          isClosed: challenge.isClosed,
          isLockedForStudents: challenge.isLockedForStudents,
          lifecycleStatus: Challenge.getLifecycleStatus(challenge),
          week: challenge.week,
          publishAt: challenge.publishAt,
          publishMode: Challenge.getPublishMode(challenge),
          submissionDeadlineAt: require("../classroom/lifecycle").deadline(
            req.learnerClassroom,
            challenge,
          ),
          closeSubmissionsAt: challenge.closeSubmissionsAt,
          automationMode: challenge.automationMode,
          automationStatus: challenge.automationStatus,
        },
        submissionStatus,
      },
    });
  } catch (error) {
    console.error("Error getting current challenge:", error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get current challenge (admin-facing)
 * GET /api/admin/challenges/current
 */
exports.getCurrentScenarioForAdmin = async function (req, res) {
  try {
    const { classroomId } = req.query;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    if (!classroomId) {
      return res
        .status(400)
        .json({ error: "classroomId query parameter is required" });
    }

    // Verify admin access
    await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    // Get active challenge
    const challenge = await Challenge.getActiveScenario(classroomId);

    if (!challenge) {
      // Treat "no current challenge" as an empty state, not an error
      return res.status(200).json({ success: true, data: null });
    }

    res.json({
      success: true,
      data: {
        challenge: {
          id: challenge._id,
          title: challenge.title,
          description: challenge.description,
          variables: challenge.variables,
          isPublished: challenge.isPublished,
          isClosed: challenge.isClosed,
          isLockedForStudents: challenge.isLockedForStudents,
          lifecycleStatus: Challenge.getLifecycleStatus(challenge),
          publishAt: challenge.publishAt,
          publishMode: Challenge.getPublishMode(challenge),
          submissionDeadlineAt: challenge.submissionDeadlineAt,
          closeSubmissionsAt: challenge.closeSubmissionsAt,
          automationMode: challenge.automationMode,
          automationStatus: challenge.automationStatus,
          automationError: challenge.automationError,
        },
      },
    });
  } catch (error) {
    console.error("Error getting current challenge for admin:", error);
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get student challenges by classroom
 * GET /api/student/challenges
 */
exports.getStudentScenariosByClassroom = async function (req, res) {
  try {
    const { classroomId: classroomId } = req.query;
    const member = req.user;

    if (!classroomId) {
      return res.status(400).json({ error: "classroomId is required" });
    }

    // Verify enrollment
    const isEnrolled = await Enrollment.findByClassAndUser(classroomId, member._id);
    if (!isEnrolled) {
      return res.status(403).json({ error: "Not enrolled in this class" });
    }

    // Get all challenges for the classroom
    const challenges = await Challenge.getScenariosByClass(classroomId, {
      includeClosed: true,
    });

    // Filter to challenges whose published start is available to students.
    const publishedScenarios = challenges.filter((challenge) =>
      Challenge.isVisibleToStudents(challenge),
    );

    const studentOrganizationId =
      req.organization?._id || publishedScenarios[0]?.organization;
    const [variableDefinitions, metricDefinitions] = await Promise.all([
      VariableDefinition.find({
        classroomId,
        organization: studentOrganizationId,
        isActive: true,
      }).lean(),
      MetricDefinition.find({
        classroomId,
        organization: studentOrganizationId,
        isActive: true,
      })
        .sort({ sortOrder: 1, label: 1 })
        .lean(),
    ]);

    // For each challenge, fetch decision, outcome, and ledger entry
    const scenariosWithData = await Promise.all(
      publishedScenarios.map(async (challenge) => {
        // Get member decision with variables for this challenge
        const decision = await Decision.getSubmission(
          classroomId,
          challenge._id,
          member._id,
        );

        // Get challenge outcome
        const outcome = await Outcome.getOutcomeByScenario(challenge._id);

        // Get ledger entry for this challenge and member
        const ledgerEntry = await LedgerEntry.getLedgerEntry(
          challenge._id,
          member._id,
        );

        const canViewResults = canStudentViewResults(
          challenge,
          decision,
          ledgerEntry,
        );
        const safeOutcome =
          outcome && canViewResults
            ? {
                ...outcome.toObject(),
                hiddenNotes: undefined,
              }
            : null;

        return {
          ...challenge,
          submissionDeadlineAt: require("../classroom/lifecycle").deadline(
            req.learnerClassroom,
            challenge,
          ),
          decision: decision || null,
          ...require("../decision/completion").completion(challenge, decision, isEnrolled),
          outcome: safeOutcome,
          ledgerEntry: canViewResults
            ? serializeStudentLedgerEntry(ledgerEntry, {
                outcomeNotes: safeOutcome?.notes || "",
                variableDefinitions,
                metricDefinitions,
              })
            : null,
        };
      }),
    );

    res.json({
      success: true,
      data: scenariosWithData,
    });
  } catch (error) {
    console.error("Error getting student challenges by classroom:", error);
    if (error.name === "CastError") {
      return res.status(400).json({ error: "Invalid id provided" });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get challenge by id for student
 * GET /api/student/challenges/:id
 */
exports.getScenarioByIdForStudent = async function (req, res) {
  try {
    const { id } = req.params;
    const member = req.user;

    // Get challenge by id (without organizationId for students)
    const challenge = await Challenge.getScenarioById(id);

    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    // Scheduled challenges are indistinguishable from missing challenges to students.
    if (!Challenge.isVisibleToStudents(challenge)) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    // Verify enrollment
    const isEnrolled = await Enrollment.findByClassAndUser(
      challenge.classroomId,
      member._id,
    );
    if (!isEnrolled) {
      return res.status(403).json({ error: "Not enrolled in this class" });
    }

    // Get member decision with variables for this challenge
    const decision = await Decision.getSubmission(
      challenge.classroomId,
      challenge._id,
      member._id,
    );

    // Get challenge outcome
    const outcome = await Outcome.getOutcomeByScenario(challenge._id);

    // Get ledger entry for this challenge and member
    const ledgerEntry = await LedgerEntry.getLedgerEntry(
      challenge._id,
      member._id,
    );

    const canViewResults = canStudentViewResults(
      challenge,
      decision,
      ledgerEntry,
    );
    const safeOutcome =
      outcome && canViewResults
        ? {
            ...outcome.toObject(),
            hiddenNotes: undefined,
          }
        : null;
    const [variableDefinitions, metricDefinitions] = canViewResults
      ? await Promise.all([
          VariableDefinition.find({
            classroomId: challenge.classroomId,
            organization: challenge.organization,
            isActive: true,
          }).lean(),
          MetricDefinition.find({
            classroomId: challenge.classroomId,
            organization: challenge.organization,
            isActive: true,
          })
            .sort({ sortOrder: 1, label: 1 })
            .lean(),
        ])
      : [[], []];

    const studentChallenge = { ...challenge };
    delete studentChallenge.grading;
    studentChallenge.submissionDeadlineAt = require("../classroom/lifecycle").deadline(
      req.learnerClassroom,
      challenge,
    );
    res.json({
      success: true,
      data: {
        ...studentChallenge,
        decision: decision || null,
        ...require("../decision/completion").completion(challenge, decision, isEnrolled),
        outcome: safeOutcome,
        ledgerEntry: canViewResults
          ? serializeStudentLedgerEntry(ledgerEntry, {
              outcomeNotes: safeOutcome?.notes || "",
              variableDefinitions,
              metricDefinitions,
            })
          : null,
      },
    });
  } catch (error) {
    console.error("Error getting challenge by id for student:", error);
    if (error.name === "CastError") {
      return res.status(400).json({ error: "Invalid id provided" });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Delete challenge
 * DELETE /api/admin/challenges/:challengeId
 */
exports.deleteScenario = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization?._id;
    const clerkUserId = req.clerkUser.id;

    // Find challenge to verify it exists and user has access
    const challenge = await Challenge.findById(challengeId);
    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    // Verify admin access
    await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId,
    );

    // Delete challenge and all related data (cascade delete)
    const deletedScenario = await Challenge.deleteScenario(challengeId);

    if (!deletedScenario) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    res.json({
      success: true,
      message: "Challenge and all related data deleted successfully",
    });
  } catch (error) {
    console.error("Error deleting challenge:", error);
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};
/**
 * Export challenge decisions as CSV
 * GET /api/admin/challenges/:challengeId/export
 */
exports.exportScenario = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    const challenge = await Challenge.getScenarioById(
      challengeId,
      organizationId,
    );
    if (!challenge)
      return res.status(404).json({ error: "Challenge not found" });

    await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId,
    );

    // ✅ generate CSV content (string or Buffer)
    const result = await Challenge.processScenarioExport(
      challengeId,
      organizationId,
    );

    // Tell browser to download it
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${result.fileName}"`,
    );
    // optional: helps with proxies/buffers
    res.setHeader("Content-Length", Buffer.byteLength(result.csv, "utf8"));

    return res.status(200).send(result.csv);
  } catch (error) {
    console.error("Error exporting challenge:", error);
    if (error.message === "Class not found")
      return res.status(404).json({ error: error.message });
    if (error.message.includes("Insufficient permissions"))
      return res.status(403).json({ error: error.message });
    return res.status(500).json({ error: error.message });
  }
};

/**
 * Generate or regenerate the teacher-only aggregate challenge debrief.
 * POST /api/admin/challenges/:challengeId/debrief
 */
exports.generateScenarioDebrief = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    const challenge = await Challenge.findOne({
      _id: challengeId,
      organization: organizationId,
    }).select("classroomId");
    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId,
    );

    const result = await challengeDebriefService.generateChallengeDebrief({
      challengeId,
      organizationId,
      force: true,
    });

    return res.status(200).json({
      success: true,
      data: { teacherDebrief: result.teacherDebrief },
    });
  } catch (error) {
    console.error("Error generating challenge debrief:", error);
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    return res.status(500).json({ error: error.message });
  }
};

/**
 * Release feedback manually
 * POST /api/admin/challenges/:challengeId/release-feedback
 */
exports.releaseFeedbackScenario = async function (req, res) {
  try {
    const { challengeId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Find challenge as Mongoose document
    const challenge = await Challenge.findOne({
      _id: challengeId,
      organization: organizationId,
    });

    if (!challenge) {
      return res.status(404).json({ error: "Challenge not found" });
    }

    // Verify admin access
    await Classroom.validateAdminAccess(
      challenge.classroomId,
      clerkUserId,
      organizationId,
    );

    if (challenge.isFeedbackReleased) {
      return res.status(400).json({
        error: "Feedback is already released",
      });
    }

    const hasNonTerminalJobs = await SimulationJob.exists({
      challengeId: challenge._id,
      status: { $in: ["pending", "running"] },
    });
    if (hasNonTerminalJobs || !isChallengeCalculationComplete(challenge)) {
      return res.status(409).json({
        error: "Results are still being calculated",
      });
    }

    // Claim the release atomically so duplicate requests (for example, from
    // two open browser tabs) cannot send the notification twice.
    const releasedChallenge = await Challenge.findOneAndUpdate(
      {
        _id: challenge._id,
        organization: organizationId,
        isFeedbackReleased: { $ne: true },
      },
      {
        $set: {
          isFeedbackReleased: true,
          automationStatus: "feedbackReleased",
          automationLastCheckedAt: new Date(),
        },
      },
      { new: true, runValidators: true },
    );

    if (!releasedChallenge) {
      return res.status(400).json({
        error: "Feedback is already released",
      });
    }

    await require("../teachingTools/schedule").onRelease(releasedChallenge)
      .catch(error => console.warn("Could not refresh teaching deck", error.name));
    // Trigger student notifications in bulk
    await LedgerEntry.sendResultsNotifications(releasedChallenge._id);

    res.json({
      success: true,
      message: "Feedback released successfully and notifications sent.",
      data: releasedChallenge,
    });
  } catch (error) {
    console.error("Error releasing feedback:", error);
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

exports.updateProcessingSettings = async function (req, res) {
  try {
    const challenge =
      await require("../job/lib/challengeProcessing").updateSettings(
        req.params.challengeId,
        req.organization._id,
        req.clerkUser.id,
        req.body,
      );
    res.json({ success: true, data: challenge });
  } catch (error) {
    const status =
      error.statusCode ||
      (error.message.includes("Insufficient permissions")
        ? 403
        : error.name === "CastError"
          ? 400
          : 500);
    res.status(status).json({ error: error.message });
  }
};
