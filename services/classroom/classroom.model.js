const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");
const { validPoints } = require("../../lib/gradingSettings");
const Enrollment = require("../enrollment/enrollment.model");
const Challenge = require("../challenge/challenge.model");
const Decision = require("../decision/decision.model");
const LedgerEntry = require("../ledger/ledger.model");
const Outcome = require("../outcome/outcome.model");
const Profile = require("../profile/profile.model");
const VariableDefinition = require("../variableDefinition/variableDefinition.model");
const ClassroomTemplate = require("../classroomTemplate/classroomTemplate.model");
const {
  serializeStudentLedgerEntry,
} = require("../ledger/studentResultSerializer");

async function buildLeaderboardCategory({
  classroomId,
  organizationId,
  definition,
  direction,
  limit = 5,
  student,
}) {
  const metricField = `metrics.${definition.key}`;
  const metricExpression = `$${metricField}`;
  const aggregation =
    definition.aggregation === "none" ? "last" : definition.aggregation;
  const aggregationExpression =
    aggregation === "last"
      ? { $first: metricExpression }
      : aggregation === "avg"
        ? { $avg: metricExpression }
        : aggregation === "max"
          ? { $max: metricExpression }
          : aggregation === "min"
            ? { $min: metricExpression }
            : { $sum: metricExpression };
  const sortDirection = direction === "asc" ? 1 : -1;
  const pipeline = [
    {
      $match: {
        classroomId: new mongoose.Types.ObjectId(classroomId),
        organization: new mongoose.Types.ObjectId(organizationId),
        challengeId: student ? { $in: student.releasedIds } : { $ne: null },
        [metricField]: { $type: "number" },
      },
    },
  ];

  if (aggregation === "last") {
    pipeline.push({ $sort: { createdDate: -1, _id: -1 } });
  }

  pipeline.push(
    {
      $group: {
        _id: "$userId",
        metricTotal: aggregationExpression,
        classroomId: { $first: "$classroomId" },
        organization: { $first: "$organization" },
      },
    },
    {
      $lookup: {
        from: "profiles",
        let: {
          userIdField: "$_id",
          classroomIdField: "$classroomId",
          organizationField: "$organization",
        },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$userId", "$$userIdField"] },
                  { $eq: ["$classroomId", "$$classroomIdField"] },
                  { $eq: ["$organization", "$$organizationField"] },
                ],
              },
            },
          },
          { $project: { shopName: 1, studentId: 1, _id: 1 } },
        ],
        as: "profile",
      },
    },
    { $unwind: { path: "$profile", preserveNullAndEmptyArrays: false } },
    {
      $project: {
        _id: 0,
        userId: "$_id",
        metricTotal: 1,
        profileName: "$profile.shopName",
        profileId: "$profile._id",
        studentId: "$profile.studentId",
      },
    },
    {
      $sort: {
        metricTotal: sortDirection,
        profileName: 1,
        userId: 1,
      },
    }
  );

  if (student) {
    // Rank the full class to find the viewer even beyond the top five. Never
    // return classmates' identifiers from the student aggregation.
    pipeline.push({
      $project: {
        profileName: 1,
        metricTotal: 1,
        isSelf: { $eq: ["$userId", new mongoose.Types.ObjectId(student.memberId)] },
      },
    });
  } else {
    // One extra row detects ties crossing the displayed cutoff.
    pipeline.push({ $limit: limit + 1 });
  }

  const rows = student && !student.releasedIds.length
    ? []
    : await LedgerEntry.aggregate(pipeline);
  let previousRank = 0;
  const entries = [];
  let ownEntry = null;
  rows.forEach((row, index) => {
    const tiedWithPrevious = rows[index - 1]?.metricTotal === row.metricTotal;
    if (!tiedWithPrevious) previousRank = index + 1;
    if (index >= limit && !row.isSelf) return;
    const isTied = tiedWithPrevious || rows[index + 1]?.metricTotal === row.metricTotal;
    const entry = { ...row, rank: previousRank, isTied };
    if (index < limit) entries.push(entry);
    else ownEntry = entry;
  });

  return {
    metric: {
      key: definition.key,
      label: definition.label,
      format: definition.format,
      aggregation: definition.aggregation,
      leaderboardSortDirection: direction,
      isPrimaryLeaderboardMetric:
        definition.isPrimaryLeaderboardMetric === true,
    },
    direction,
    entries,
    ...(student && { ownEntry }),
  };
}
/**
 * @openapi
 * components:
 *   schemas:
 *     Classroom:
 *       type: object
 *       required:
 *         - name
 *         - ownership
 *       properties:
 *         _id:
 *           type: string
 *           description: The Mongoose ObjectId of the classroom.
 *         name:
 *           type: string
 *           description: Classroom name.
 *         description:
 *           type: string
 *           description: Classroom description.
 *         isActive:
 *           type: boolean
 *           description: Active status of the classroom.
 *         ownership:
 *           type: string
 *           description: The owner Member ObjectId.
 *         imageUrl:
 *           type: string
 *           description: Optional header image URL.
 *         billingMode:
 *           type: string
 *           enum: [student_paid, teacher_paid_roster]
 *         joinPolicy:
 *           type: string
 *           enum: [invite_link, open, roster_only, closed]
 *         studentPaysAllowed:
 *           type: boolean
 *         allowedDomains:
 *           type: array
 *           items:
 *             type: string
 *         accessCode:
 *           type: string
 *         allowAnonymousJoin:
 *           type: boolean
 *         startingCapital:
 *           type: number
 *           readOnly: true
 *         operatingDefaults:
 *           type: object
 *           readOnly: true
 *         cashRule:
 *           type: string
 *           readOnly: true
 *         prompts:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               role:
 *                 type: string
 *                 enum: [system, user, assistant, developer]
 *               content:
 *                 type: string
 *         automationSettings:
 *           type: object
 *           properties:
 *             enabled:
 *               type: boolean
 *             timezone:
 *               type: string
 *             defaultReleaseDay:
 *               type: string
 *             defaultReleaseTime:
 *               type: string
 *             defaultDueDay:
 *               type: string
 *             defaultDueTime:
 *               type: string
 *             defaultCloseDelayHours:
 *               type: number
 *             defaultProcessDelayHours:
 *               type: number
 *             defaultFeedbackReleaseMode:
 *               type: string
 *               enum: [IMMEDIATE, DELAYED, MANUAL]
 *             missingSubmissionPolicy:
 *               type: string
 *               enum: [FORWARD_PREVIOUS, USE_DEFAULTS, SKIP]
 *     LeaderboardMetric:
 *       type: object
 *       properties:
 *         key:
 *           type: string
 *         label:
 *           type: string
 *         format:
 *           type: string
 *           enum: [currency, count, units, percent, text]
 *         aggregation:
 *           type: string
 *           enum: [sum, avg, last, max, min, none]
 *         leaderboardSortDirection:
 *           type: string
 *           enum: [asc, desc]
 *         isPrimaryLeaderboardMetric:
 *           type: boolean
 *     LeaderboardEntry:
 *       type: object
 *       properties:
 *         userId:
 *           type: string
 *         profileId:
 *           type: string
 *         profileName:
 *           type: string
 *         studentId:
 *           type: string
 *         metricTotal:
 *           type: number
 *         rank:
 *           type: integer
 *         isTied:
 *           type: boolean
 *     LeaderboardCategory:
 *       type: object
 *       properties:
 *         metric:
 *           $ref: '#/components/schemas/LeaderboardMetric'
 *         direction:
 *           type: string
 *           enum: [asc, desc]
 *         entries:
 *           type: array
 *           maxItems: 5
 *           items:
 *             $ref: '#/components/schemas/LeaderboardEntry'
 *     InstructorDashboard:
 *       type: object
 *       properties:
 *         leaderboardMetric:
 *           allOf:
 *             - $ref: '#/components/schemas/LeaderboardMetric'
 *           nullable: true
 *         leaderboardTop10:
 *           type: array
 *           description: Backward-compatible leaderboard for the configured primary metric.
 *           items:
 *             $ref: '#/components/schemas/LeaderboardEntry'
 *         leaderboards:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/LeaderboardCategory'
 */
const Allowance = require("../licensing/classroomAllowance.model");
const classroomSchema = new mongoose.Schema({
  allocationManaged: { type: Boolean, immutable: true },
  firstChallengeOpenedAt: Date,
  enrollmentDays: { type: Number, default: 14, min: 1, max: 30, validate: Number.isInteger },
  enrollmentEndsAt: Date,
  closesAt: Date,
  closedAccess: { type: String, enum: ["read_only", "none"], default: "read_only" },
  closureHistory: { type: [{ _id: false, closedAt: Date, reopenedAt: Date }], default: undefined, select: false },
  lifecycleRevision: {type: Number, default: 0},
  startingCapital: { type: Number, default: 50000, min: 0 },
  cashRule: { type: String, default: "supply_chain" },
  operatingDefaults: { type: mongoose.Schema.Types.Mixed, default: {} },
  rosterReviewCount: Number,
  inviteCopiedAt: Date,
  economicsLocked: { type: Boolean, default: false },
  restoringTemplate: { type: Boolean, default: false, select:false },
  gradingSettings: {
    type: new mongoose.Schema({
      defaultChallengePoints: { type: Number, required: true, validate: validPoints },
    }, { _id: false }),
    default: undefined,
    select: false,
  },
  name: {
    type: String,
    required: true,
  },
  description: {
    type: String,
    default: "",
  },
  isActive: {
    type: Boolean,
    default: true,
  },
  isSimulationClassroom: {
    type: Boolean,
    default: false,
    index: true,
  },
  ownership: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Member",
    required: true,
    index: true,
  },
  imageUrl: {
    type: String,
    required: false,
  },
  billingMode: {
    type: String,
    enum: [
      "student_paid",
      "teacher_paid_roster",
    ],
    default: "student_paid",
    index: true,
  },
  joinPolicy: {
    type: String,
    enum: ["invite_link", "open", "roster_only", "closed"],
    default: "invite_link",
    index: true,
  },
  studentPaysAllowed: {
    type: Boolean,
    default: true,
  },
  allowedDomains: {
    type: [String],
    default: [],
  },
  accessCode: {
    type: String,
    default: "",
  },
  allowAnonymousJoin: {
    type: Boolean,
    default: true,
  },
  // AI prompt building blocks that do NOT depend on challenge/decision/profile data.
  // These are prepended to OpenAI messages for simulations.
  // Example:
  // [{ role: "system", content: "..." }, { role: "user", content: "..." }]
  prompts: {
    type: [
      {
        role: {
          type: String,
          required: true,
          enum: ["system", "user", "assistant", "developer"],
        },
        content: {
          type: String,
          required: true,
        },
      },
    ],
    default: [],
  },
  automationSettings: {
    enabled: {
      type: Boolean,
      default: false,
    },
    timezone: {
      type: String,
      default: "America/Chicago",
    },
    defaultReleaseDay: {
      type: String,
      default: "Monday",
    },
    defaultReleaseTime: {
      type: String,
      default: "08:00",
    },
    defaultDueDay: {
      type: String,
      default: "Friday",
    },
    defaultDueTime: {
      type: String,
      default: "23:59",
    },
    defaultCloseDelayHours: {
      type: Number,
      default: 0,
    },
    defaultProcessDelayHours: {
      type: Number,
      default: 0,
    },
    defaultFeedbackReleaseMode: {
      type: String,
      enum: ["IMMEDIATE", "DELAYED", "MANUAL"],
      default: "IMMEDIATE",
    },
    missingSubmissionPolicy: {
      type: String,
      enum: ["FORWARD_PREVIOUS", "USE_DEFAULTS", "SKIP"],
      default: "USE_DEFAULTS",
    },
  },
}).add(baseSchema);

// Indexes for performance
classroomSchema.index({ organization: 1, name: 1 });
classroomSchema.index({ organization: 1, isActive: 1 });
classroomSchema.index({ organization: 1, createdDate: -1 });

// Virtual for enrollment count
classroomSchema.virtual("enrollmentCount", {
  ref: "Enrollment",
  localField: "_id",
  foreignField: "classroomId",
  count: true,
});

// Static methods
classroomSchema.statics.findByOrganization = function (orgId) {
  return this.find({ organization: orgId });
};

classroomSchema.statics.findActiveByOrganization = function (orgId) {
  return this.find({ organization: orgId, isActive: true });
};

/**
 * Get dashboard data for a class
 * @param {string} classroomId - Class ID
 * @param {string} organizationId - Organization ID for scoping
 * @returns {Promise<Object>} Dashboard data
 */
classroomSchema.statics.getDashboard = async function (
  classroomId,
  organizationId
) {
  const classDoc = await this.findOne({
    _id: classroomId,
    organization: organizationId,
  })
    .select(
      "name description isActive closesAt closedAccess enrollmentEndsAt enrollmentDays firstChallengeOpenedAt allocationManaged automationSettings lifecycleRevision",
    )
    .lean();

  if (!classDoc) {
    throw new Error("Class not found");
  }

  const MetricDefinition = require("../metricDefinition/metricDefinition.model");
  // These reads are independent; avoid paying each database round trip serially.
  const [
    studentCount,
    activeScenario,
    leaderboardDefinitions,
    metricDefinitionCount,
    publishedScenarios,
  ] = await Promise.all([
    Enrollment.countByClass(classroomId),
    Challenge.getActiveScenario(classroomId),
    MetricDefinition.find({
      classroomId,
      organization: organizationId,
      isActive: true,
      dataType: "number",
    })
      .sort({ sortOrder: 1, label: 1 })
      .lean(),
    MetricDefinition.countDocuments({
      classroomId,
      organization: organizationId,
    }),
    Challenge.find({
      classroomId,
      organization: organizationId,
      isPublished: true,
      isClosed: false,
    })
      .select("_id")
      .lean(),
  ]);
  const activeScenarioData = activeScenario
    ? {
        id: activeScenario._id,
        title: activeScenario.title,
        submissionDeadlineAt: activeScenario.submissionDeadlineAt,
        closeSubmissionsAt: activeScenario.closeSubmissionsAt,
        description: activeScenario.description,
        variables: activeScenario.variables,
        isPublished: activeScenario.isPublished,
        isClosed: activeScenario.isClosed,
        isLockedForStudents: activeScenario.isLockedForStudents,
        lifecycleStatus: Challenge.getLifecycleStatus(activeScenario),
        publishMode: Challenge.getPublishMode(activeScenario),
      }
    : null;

  const leaderboardDef =
    MetricDefinition.selectLeaderboardDefinition(leaderboardDefinitions);
  const leaderboardSelections =
    MetricDefinition.selectLeaderboardDefinitions(leaderboardDefinitions);

  const [submissionsCompleted, categories, pendingApprovals] = await Promise.all([
    activeScenario
      ? require("../decision/completion").participation(activeScenario)
      : { submittedCount: 0, totalEnrolled: studentCount },
    Promise.all(
      leaderboardSelections.map(({ definition, direction }) =>
        buildLeaderboardCategory({
          classroomId,
          organizationId,
          definition,
          direction,
          // Reuse the primary metric's aggregation for both ranking surfaces.
          limit: definition.key === leaderboardDef?.key ? 10 : 5,
        })
      )
    ),
    publishedScenarios.length
      ? Outcome.countDocuments({
          organization: organizationId,
          challengeId: { $in: publishedScenarios.map((scenario) => scenario._id) },
          approved: false,
        })
      : 0,
  ]);
  const primaryCategory = categories.find(
    ({ metric }) => metric.key === leaderboardDef?.key
  );
  const leaderboardMetric = primaryCategory?.metric || null;
  const leaderboardTop10 = primaryCategory?.entries || [];
  const leaderboards = categories.map((category) => ({
    ...category,
    entries: category.entries.slice(0, 5),
  }));

  return {
    lifecycle: require("./lifecycle").state(classDoc),
    className: classDoc.name,
    classDescription: classDoc.description,
    isActive: classDoc.isActive,
    students: studentCount,
    activeScenario: activeScenarioData,
    submissionsCompleted: submissionsCompleted.submittedCount,
    eligibleStudents: submissionsCompleted.totalEnrolled,
    leaderboardTop10: leaderboardTop10,
    leaderboardMetric: leaderboardMetric,
    leaderboards,
    metricDefinitionCount,
    pendingApprovals: pendingApprovals,
  };
};

classroomSchema.statics.getStudentDashboard = async function (
  classroomId,
  organizationId,
  memberId,
  { includeLeaderboards = true } = {}
) {
  const classDoc = await this.findOne({
    _id: classroomId,
    organization: organizationId,
  });
  if (!classDoc) {
    throw new Error("Class not found");
  }

  const activeScenario = await Challenge.getActiveScenario(classroomId);
  const visibleScenario = Challenge.isVisibleToStudents(activeScenario)
    ? activeScenario
    : null;
  const activeScenarioData = visibleScenario
    ? {
        id: visibleScenario._id,
        title: visibleScenario.title,
        description: visibleScenario.description,
        variables: visibleScenario.variables,
        isPublished: visibleScenario.isPublished,
        isClosed: visibleScenario.isClosed,
        isLockedForStudents: visibleScenario.isLockedForStudents,
        lifecycleStatus: Challenge.getLifecycleStatus(visibleScenario),
        publishMode: Challenge.getPublishMode(visibleScenario),
        week: visibleScenario.week,
        publishAt: visibleScenario.publishAt,
        submissionDeadlineAt: require("./lifecycle").deadline(classDoc, visibleScenario),
        closeSubmissionsAt: visibleScenario.closeSubmissionsAt,
        automationStatus: visibleScenario.automationStatus,
      }
    : null;

  // Get the submission for the student for the active challenge
  const decision = visibleScenario
    ? await Decision.getSubmission(
        classroomId,
        visibleScenario._id,
        memberId
      )
    : null;

  const submissionData = decision
    ? {
        ...decision,
        id: decision._id,
        variables: decision.variables,
      }
    : null;

  const MetricDefinition = require("../metricDefinition/metricDefinition.model");
  const [
    profile,
    metricDefinitions,
    variableDefinitions,
    releasedChallenges,
    publishedChallenges,
    enrollment,
  ] = await Promise.all([
    Profile.findOne({
      classroomId,
      userId: memberId,
      organization: organizationId,
    })
      .lean(),
    MetricDefinition.find({
      classroomId,
      organization: organizationId,
      isActive: true,
    })
      .sort({ sortOrder: 1, label: 1 })
      .lean(),
    VariableDefinition.find({
      classroomId,
      organization: organizationId,
      isActive: true,
    }).lean(),
    Challenge.find({
      classroomId,
      organization: organizationId,
      isPublished: true,
      isClosed: true,
      $or: [
        { isFeedbackReleased: true },
        { feedbackReleaseMode: "IMMEDIATE" },
      ],
    })
      .sort({ week: -1, createdDate: -1 })
      .lean(),
    Challenge.find({ classroomId, organization: organizationId, isPublished: true, week: { $ne: 0 } }).select("_id").lean(),
    Enrollment.findByClassAndUser(classroomId, memberId).lean(),
  ]);

  const completedChallengeCount = await Decision.countDocuments({
    classroomId, organization: organizationId, userId: memberId,
    challengeId: { $in: publishedChallenges.map((c) => c._id) },
    ...require("../decision/completion").submittedQuery,
  });
  const challengeIds = releasedChallenges.map((challenge) => challenge._id);
  const selections = includeLeaderboards
    ? MetricDefinition.selectLeaderboardDefinitions(metricDefinitions, "student")
    : [];
  const [studentEntries, outcomes, leaderboards] = await Promise.all([
    challengeIds.length
      ? LedgerEntry.find({
          classroomId,
          organization: organizationId,
          userId: memberId,
          challengeId: { $in: challengeIds },
        }).lean()
      : [],
    challengeIds.length
      ? Outcome.find({
          organization: organizationId,
          challengeId: { $in: challengeIds },
        })
          .select("challengeId notes")
          .lean()
      : [],
    Promise.all(selections.map(({ definition, direction }) =>
      buildLeaderboardCategory({
        classroomId,
        organizationId,
        definition,
        direction,
        student: { memberId, releasedIds: challengeIds },
      })
    )),
  ]);

  const metricsToObject = (metrics) => {
    if (!metrics) return {};
    if (metrics instanceof Map) return Object.fromEntries(metrics);
    return { ...metrics };
  };

  const entriesByChallenge = new Map(
    studentEntries.map((entry) => [entry.challengeId.toString(), entry])
  );
  const outcomesByChallenge = new Map(
    outcomes.map((outcome) => [outcome.challengeId.toString(), outcome])
  );

  const recentResults = releasedChallenges
    .map((challenge) => {
      const challengeId = challenge._id.toString();
      const entry = entriesByChallenge.get(challengeId);
      if (!entry) return null;

      const outcomeNotes = outcomesByChallenge.get(challengeId)?.notes || "";
      const safeEntry = serializeStudentLedgerEntry(entry, {
        outcomeNotes,
        variableDefinitions,
        metricDefinitions,
      });

      return {
        challengeId,
        title: challenge.title,
        week: challenge.week,
        completedAt: entry.createdDate,
        metrics: safeEntry.metrics,
        summary: safeEntry.summary,
        randomEvent: safeEntry.randomEvent,
        outcomeNotes,
        resultExplanation: safeEntry.resultExplanation,
      };
    })
    .filter(Boolean);

  let classStatistics = null;
  const latestResult = recentResults[0] || null;
  if (latestResult) {
    const classEntries = await LedgerEntry.find({
      classroomId,
      organization: organizationId,
      challengeId: latestResult.challengeId,
    })
      .select("userId metrics")
      .lean();

    const numericDefinitions = metricDefinitions.filter(
      (definition) => definition.dataType === "number"
    );
    const averages = {};
    numericDefinitions.forEach((definition) => {
      const total = classEntries.reduce((sum, entry) => {
        const value = Number(metricsToObject(entry.metrics)[definition.key]);
        return sum + (Number.isFinite(value) ? value : 0);
      }, 0);
      averages[definition.key] =
        classEntries.length > 0 ? total / classEntries.length : 0;
    });

    const leaderboardDefinition =
      MetricDefinition.selectLeaderboardDefinition(numericDefinitions);
    let rank = null;

    if (leaderboardDefinition) {
      const direction =
        leaderboardDefinition.leaderboardSortDirection === "asc" ? 1 : -1;
      const rankedEntries = classEntries
        .map((entry) => ({
          ...entry,
          leaderboardValue: Number(
            metricsToObject(entry.metrics)[leaderboardDefinition.key]
          ),
        }))
        .filter((entry) => Number.isFinite(entry.leaderboardValue))
        .sort(
          (a, b) =>
            (a.leaderboardValue - b.leaderboardValue) * direction ||
            String(a.userId).localeCompare(String(b.userId))
        );
      const rankIndex = rankedEntries.findIndex(
        (entry) => entry.userId.toString() === memberId.toString()
      );
      rank = rankIndex >= 0 ? rankIndex + 1 : null;
    }

    classStatistics = {
      challengeId: latestResult.challengeId,
      title: latestResult.title,
      participantCount: classEntries.length,
      rank,
      averages,
      studentMetrics: latestResult.metrics,
      leaderboardMetric: leaderboardDefinition
        ? {
            key: leaderboardDefinition.key,
            label: leaderboardDefinition.label,
            format: leaderboardDefinition.format,
            aggregation: leaderboardDefinition.aggregation,
          }
        : null,
    };
  }

  return {
    lifecycle: require("./lifecycle").state(classDoc),
    className: classDoc.name,
    classDescription: classDoc.description,
    isActive: classDoc.isActive,
    activeScenario: activeScenarioData,
    decision: submissionData,
    submissionStatus: visibleScenario
      ? require("../decision/completion").submissionStatus(visibleScenario, decision, enrollment)
      : null,
    profile,
    metricDefinitions,
    latestResult,
    recentResults,
    completedChallengeCount,
    classStatistics,
    leaderboards,
  };
};

/**
 * Get roster for a class
 * @param {string} classroomId - Class ID
 * @param {string} organizationId - Organization ID for scoping
 * @returns {Promise<Array>} Roster data with student info
 * @deprecated Use Enrollment.getClassRoster() instead
 */
classroomSchema.statics.getRoster = async function (
  classroomId,
  organizationId
) {
  const classDoc = await this.findOne({
    _id: classroomId,
    organization: organizationId,
  });

  if (!classDoc) {
    throw new Error("Class not found");
  }

  // Delegate to Enrollment model
  return await Enrollment.getClassRoster(classroomId);
};

/**
 * Validate admin access to a class
 * @param {string} classroomId - Class ID
 * @param {string} clerkUserId - Clerk user ID
 * @param {string} organizationId - Organization ID
 * @returns {Promise<Object>} Class document if admin, throws error otherwise
 */
classroomSchema.statics.validateAdminAccess = async function (
  classroomId,
  clerkUserId,
  organizationId
) {
  const classDoc = await this.findOne({
    _id: classroomId,
    organization: organizationId,
  }, "+gradingSettings");

  if (!classDoc) {
    throw new Error("Class not found");
  }

  // Resolve Clerk user -> Member (needed for ownership/enrollment/org-role checks)
  const Member = require("../members/member.model");
  const member = await Member.findOne({ clerkUserId })
    .select("_id organizationMemberships")
    .lean();

  const isOwner =
    !!member &&
    !!classDoc.ownership &&
    classDoc.ownership.toString() === member._id.toString();

  const isEnrollmentAdmin = !!member
    ? !!(await Enrollment.findOne({
        classroomId,
        userId: member._id,
        role: "admin",
        isRemoved: false,
      })
        .select("_id")
        .lean())
    : false;

  const isOrgAdmin =
    !!member &&
    Array.isArray(member.organizationMemberships) &&
    member.organizationMemberships.some((m) => {
      if (!m || !m.organizationId) return false;
      return (
        m.organizationId.toString() === organizationId.toString() &&
        m.role === "org:admin"
      );
    });

  if (!isOwner && !isEnrollmentAdmin && !isOrgAdmin) {
    throw new Error("Insufficient permissions: Admin access required");
  }

  return classDoc;
};

/**
 * Validate student (enrolled user) access to a class
 * @param {string} classroomId - Class ID
 * @param {string} clerkUserId - Clerk user ID
 * @param {string} organizationId - Organization ID
 * @returns {Promise<Object>} Class document if enrolled, throws error otherwise
 */
classroomSchema.statics.validateStudentAccess = async function (
  classroomId,
  clerkUserId,
  organizationId
) {
  const classDoc = await this.findOne({
    _id: classroomId,
    organization: organizationId,
  });

  if (!classDoc) {
    throw new Error("Class not found");
  }

  if (require("./lifecycle").hidden(classDoc)) throw new Error("Class not found");
  // Resolve Clerk user -> Member
  const Member = require("../members/member.model");
  const member = await Member.findOne({ clerkUserId }).select("_id");
  if (!member) {
    throw new Error("Member not found");
  }

  // Verify enrollment exists (member or admin role)
  const Enrollment = require("../enrollment/enrollment.model");
  const enrollment = await Enrollment.findByClassAndUser(
    classroomId,
    member._id
  );
  if (!enrollment) {
    throw new Error("Not enrolled in this class");
  }

  return classDoc;
};

/**
 * Generate join link for a class
 * @param {string} classroomId - Class ID
 * @returns {string} Join link URL
 */
classroomSchema.statics.generateJoinLink = function (classroomId) {
  const baseUrl = process.env.SCALE_APP_HOST || "http://localhost:5173";
  return `${baseUrl}/class/${classroomId}/join`;
};

/**
 * Get all variable definitions for a classroom, grouped by appliesTo type.
 * Includes classroom-scoped definitions for the new scope set:
 * profile, challenge, decision, outcome.
 */
classroomSchema.statics.getAllVariableDefinitionsForClassroom = async function (
  classroomId,
  options = {}
) {
  const classroomVariableDefinitions =
    await VariableDefinition.getDefinitionsByClass(classroomId, options);

  const variableDefinitionsByType = {
    profile: [],
    challenge: [],
    decision: [],
    outcome: [],
  };

  classroomVariableDefinitions.forEach((def) => {
    if (variableDefinitionsByType[def.appliesTo]) {
      variableDefinitionsByType[def.appliesTo].push(def);
    }
  });

  return variableDefinitionsByType;
};

/**
 * Get all metric definitions for a classroom (for activeClassroom payload).
 */
classroomSchema.statics.getAllMetricDefinitionsForClassroom = async function (
  classroomId,
  options = {}
) {
  const MetricDefinition = require("../metricDefinition/metricDefinition.model");
  return await MetricDefinition.getDefinitionsForClassroom(classroomId, options);
};

/**
 * Get the canonical decision variable definitions
 * @returns {Array} Array of decision variable definition objects
 */
classroomSchema.statics.getDefaultSubmissionVariableDefinitions = function () {
  // Backward-compat wrapper: canonical defaults live on ClassroomTemplate
  return ClassroomTemplate.getDefaultSubmissionVariableDefinitions();
};

/**
 * Seed decision variable definitions for a classroom
 * Idempotent: skips variables that already exist
 * @param {string} classroomId - Class ID
 * @param {string} organizationId - Organization ID
 * @param {string} clerkUserId - Clerk user ID for createdBy/updatedBy
 * @returns {Promise<Object>} Stats object with created and skipped counts
 */
classroomSchema.statics.seedSubmissionVariables = async function (
  classroomId,
  organizationId,
  clerkUserId
) {
  const variableDefinitions =
    ClassroomTemplate.getDefaultSubmissionVariableDefinitions();
  const stats = {
    created: 0,
    skipped: 0,
    errors: 0,
  };

  for (const def of variableDefinitions) {
    try {
      const storageKey = VariableDefinition.createVariableKey({
        label: def.label,
        appliesTo: def.appliesTo,
        challengeId: null,
      });

      // Check if variable already exists
      const exists = await VariableDefinition.findOne({
        organization: organizationId,
        classroomId,
        appliesTo: def.appliesTo,
        key: storageKey,
        challengeId: null,
      }).select("_id");

      if (exists) {
        stats.skipped += 1;
        continue;
      }

      // Create the variable definition
      await VariableDefinition.createDefinition(
        classroomId,
        def,
        organizationId,
        clerkUserId
      );
      stats.created += 1;
    } catch (error) {
      console.error(
        `Error creating decision variable ${def.key} for classroom ${classroomId}:`,
        error.message
      );
      stats.errors += 1;
    }
  }

  return stats;
};

/**
 * Admin: delete all VariableDefinitions (and VariableValues) for a classroom.
 * This is destructive and intended for classroom reset/debug tools.
 * @param {string} classroomId
 * @param {string} organizationId
 * @param {Object} options
 * @param {boolean} options.deleteValues - also delete VariableValues to avoid orphaned values (default true)
 * @returns {Promise<Object>} counts
 */
classroomSchema.statics.adminDeleteAllVariableDefinitionsForClassroom =
  async function (classroomId, organizationId, options = {}) {
    const { deleteValues = true } = options;

    const VariableValue = require("../variableDefinition/variableValue.model");

    const defsRes = await VariableDefinition.deleteMany({
      organization: organizationId,
      classroomId,
    });

    let valuesRes = null;
    if (deleteValues) {
      valuesRes = await VariableValue.deleteMany({
        organization: organizationId,
        classroomId,
      });
    }

    return {
      variableDefinitionsDeleted: defsRes?.deletedCount || 0,
      variableValuesDeleted: valuesRes?.deletedCount || 0,
    };
  };

/**
 * Admin: restore a classroom from a template by wiping definitions + values and reapplying.
 * This resets profile/challenge/decision values to template defaultValue (if provided).
 *
 * @param {string} classroomId
 * @param {string} organizationId
 * @param {string} clerkUserId
 * @param {Object} options
 * @param {string} [options.templateId] - org template id to restore from
 * @param {string} [options.templateKey] - org template key (defaults to GLOBAL_DEFAULT_KEY)
 * @returns {Promise<Object>} stats
 */
classroomSchema.statics.adminRestoreTemplateForClassroom = async function (
  classroomId,
  organizationId,
  clerkUserId,
  options = {}
) {
  const { templateId, templateKey } = options;

  const VariableValue = require("../variableDefinition/variableValue.model");
  const Profile = require("../profile/profile.model");
  const Challenge = require("../challenge/challenge.model");
  const Decision = require("../decision/decision.model");

  const key = templateKey || ClassroomTemplate.GLOBAL_DEFAULT_KEY;

  let template = null;
  if (templateId) {
    template = await ClassroomTemplate.findOne({
      _id: templateId,
      organization: organizationId,
      isActive: true,
    });
  } else {
    template = await ClassroomTemplate.findOne({
      organization: organizationId,
      key,
      isActive: true,
    });
  }

  if (!template && key === ClassroomTemplate.GLOBAL_DEFAULT_KEY) {
    await ClassroomTemplate.copyGlobalToOrganization(
      organizationId,
      clerkUserId
    );
    template = await ClassroomTemplate.findOne({
      organization: organizationId,
      key,
      isActive: true,
    });
  }

  if (!template) {
    throw new Error("Template not found");
  }

  template.validateEconomics();
  // Reserve the classroom before clearing definitions. Opening a store takes
  // the same document lock, so a concurrent enrollment cannot race a restore.
  const scope = {_id:classroomId, organization:organizationId};
  const restoring = await this.findOneAndUpdate(
    {...scope, economicsLocked:{$ne:true}, restoringTemplate:{$ne:true}},
    {$set:{restoringTemplate:true}}
  );
  if (!restoring) throw new Error("Cannot restore a template after a store has opened or during another restore");
  try {
    if (await require("../ledger/ledger.model").exists({classroomId,organization:organizationId})) {
      throw new Error("Cannot restore a template after a store has opened");
    }
  // 1) Delete all values first (to avoid unique conflicts), then definitions.
  const valuesRes = await VariableValue.deleteMany({
    organization: organizationId,
    classroomId,
  });
  const defsRes = await VariableDefinition.deleteMany({
    organization: organizationId,
    classroomId,
  });
  const MetricDefinition = require("../metricDefinition/metricDefinition.model");
  const metricDefsRes = await MetricDefinition.deleteMany({
    classroomId,
  });

  const templateApply = await template.applyToClassroom({
    classroomId,
    organizationId,
    clerkUserId,
  });

  // 2b) Reset classroom-level prompts to the template prompts (since this is a restore/reset).
  const prompts = template.payload?.prompts;
  if (Array.isArray(prompts) && prompts.length > 0) {
    await this.updateOne(
      { _id: classroomId, organization: organizationId },
      { $set: { prompts, updatedBy: clerkUserId, updatedDate: new Date() } }
    );
  }

  // 3) Reset profile/challenge/decision values to defaults (if template provides defs with defaultValue)
  // Support both new and legacy keys to ease the rename transition.
  const defsBy = template.payload?.variableDefinitionsByAppliesTo || {};
  const storeDefs = Array.isArray(defsBy.profile)
    ? defsBy.profile
    : Array.isArray(defsBy.profile)
      ? defsBy.profile
      : [];
  const scenarioDefs = Array.isArray(defsBy.challenge)
    ? defsBy.challenge
    : Array.isArray(defsBy.challenge)
      ? defsBy.challenge
      : [];
  const submissionDefs = Array.isArray(defsBy.decision)
    ? defsBy.decision
    : Array.isArray(defsBy.decision)
      ? defsBy.decision
      : [];

  const reseed = async (appliesTo, owners, defs) => {
    const usableDefs = (defs || []).filter(
      (d) =>
        d && d.key && d.defaultValue !== undefined && d.defaultValue !== null
    );
    if (owners.length === 0 || usableDefs.length === 0) return 0;

    const ops = [];
    for (const owner of owners) {
      for (const def of usableDefs) {
        ops.push({
          insertOne: {
            document: {
              organization: organizationId,
              classroomId,
              appliesTo,
              ownerId: owner._id,
              variableKey: def.key,
              value: def.defaultValue,
              createdBy: clerkUserId,
              updatedBy: clerkUserId,
            },
          },
        });
      }
    }

    if (ops.length === 0) return 0;
    const res = await VariableValue.bulkWrite(ops, { ordered: false });
    return res?.insertedCount || 0;
  };

  const [profiles, challenges, decisions] = await Promise.all([
    Profile.find({ organization: organizationId, classroomId })
      .select("_id")
      .lean(),
    Challenge.find({ organization: organizationId, classroomId })
      .select("_id")
      .lean(),
    Decision.find({ organization: organizationId, classroomId })
      .select("_id")
      .lean(),
  ]);

  const storeValuesCreated = await reseed("profile", profiles, storeDefs);
  const scenarioValuesCreated = await reseed(
    "challenge",
    challenges,
    scenarioDefs
  );
  const submissionValuesCreated = await reseed(
    "decision",
    decisions,
    submissionDefs
  );

  return {
    variableValuesDeleted: valuesRes?.deletedCount || 0,
    variableDefinitionsDeleted: defsRes?.deletedCount || 0,
    metricDefinitionsDeleted: metricDefsRes?.deletedCount || 0,
    templateApply,
    reseeded: {
      storeValuesCreated,
      scenarioValuesCreated,
      submissionValuesCreated,
    },
  };
  } finally {
    await this.updateOne(scope,{$unset:{restoringTemplate:1}});
  }
};

/**
 * Delete a classroom and all associated data (cascade delete)
 * Deletes: enrollments, challenges, decisions, outcomes, ledgerEntries,
 *          profiles, variableDefinitions, variableValues, simulationJobs, notifications
 *
 * @param {string} classroomId - Classroom ID
 * @param {string} organizationId - Organization ID for validation
 * @returns {Promise<Object>} Deletion stats
 */
classroomSchema.statics.deleteClassroom = async function (
  classroomId,
  organizationId
) {
  // Lazy load models to avoid circular dependencies
  const Profile = require("../profile/profile.model");
  const SimulationJob = require("../job/job.model");
  const VariableValue = require("../variableDefinition/variableValue.model");
  const Notification = require("../notifications/notifications.model");

  // Verify classroom exists and belongs to organization
  const classroom = await this.findOne({
    _id: classroomId,
    organization: organizationId,
  });

  if (!classroom) {
    throw new Error("Classroom not found");
  }

  const stats = {
    classroomDeleted: false,
    enrollmentsDeleted: 0,
    scenariosDeleted: 0,
    submissionsDeleted: 0,
    scenarioOutcomesDeleted: 0,
    ledgerEntriesDeleted: 0,
    storesDeleted: 0,
    variableDefinitionsDeleted: 0,
    variableValuesDeleted: 0,
    metricDefinitionsDeleted: 0,
    simulationJobsDeleted: 0,
    notificationsDeleted: 0,
  };

  // 1. Delete all notifications related to this classroom
  await require("../studentActivity/tracking").deleteTracking({ organization: organizationId, classroomId });
  const notificationsResult = await Notification.deleteMany({
    "modelData.classroom": classroomId,
  });
  stats.notificationsDeleted = notificationsResult.deletedCount || 0;

  // 2. Delete all simulation jobs for this classroom
  const simulationJobsResult = await SimulationJob.deleteMany({ classroomId });
  stats.simulationJobsDeleted = simulationJobsResult.deletedCount || 0;

  // 3. Delete all ledger entries for this classroom
  const ledgerEntriesResult = await LedgerEntry.deleteMany({ classroomId });
  stats.ledgerEntriesDeleted = ledgerEntriesResult.deletedCount || 0;

  // 4. Delete all decisions for this classroom
  const submissionsResult = await Decision.deleteMany({ classroomId });
  stats.submissionsDeleted = submissionsResult.deletedCount || 0;

  // 5. Delete all challenge outcomes for challenges in this classroom
  const challenges = await Challenge.find({ classroomId }).select("_id").lean();
  const scenarioIds = challenges.map((s) => s._id);
  if (scenarioIds.length > 0) {
    const scenarioOutcomesResult = await Outcome.deleteMany({
      challengeId: { $in: scenarioIds },
    });
    stats.scenarioOutcomesDeleted = scenarioOutcomesResult.deletedCount || 0;
  }

  // 6. Delete all challenges for this classroom
  const scenariosResult = await Challenge.deleteMany({ classroomId });
  stats.scenariosDeleted = scenariosResult.deletedCount || 0;

  // 7. Delete all profiles for this classroom
  const storesResult = await Profile.deleteMany({ classroomId });
  stats.storesDeleted = storesResult.deletedCount || 0;


  // 9. Delete all variable values for this classroom
  const variableValuesResult = await VariableValue.deleteMany({ classroomId });
  stats.variableValuesDeleted = variableValuesResult.deletedCount || 0;

  // 10. Delete all variable definitions for this classroom
  const variableDefinitionsResult = await VariableDefinition.deleteMany({
    classroomId,
  });
  stats.variableDefinitionsDeleted =
    variableDefinitionsResult.deletedCount || 0;

  // 10b. Delete all metric definitions for this classroom
  const MetricDefinition = require("../metricDefinition/metricDefinition.model");
  const metricDefinitionsResult = await MetricDefinition.deleteMany({
    classroomId,
  });
  stats.metricDefinitionsDeleted =
    metricDefinitionsResult.deletedCount || 0;

  // 11. Delete all enrollments for this classroom
  const enrollmentsResult = await Enrollment.deleteMany({ classroomId });
  stats.enrollmentsDeleted = enrollmentsResult.deletedCount || 0;

  // 12. Finally, delete the classroom itself
  await this.db.transaction(async (session) => {
    const deleted = await this.findOneAndDelete(
      { _id: classroomId, organization: organizationId },
      { session },
    );
    if (deleted?.allocationManaged && !deleted.firstChallengeOpenedAt) {
      await Allowance.change(organizationId, "release", deleted.updatedBy, session);
    }
  });

  require("../grading/grading.cleanup").afterDeletion({
    organization: organizationId,
    classroomId,
  });
  stats.classroomDeleted = true;

  return stats;
};

const { makeLicensingError } = require("../licensing/licensing.errors");

classroomSchema.statics.canCreateClassroom = function ({ organization }) {
  return Allowance.capacity(organization._id);
};

classroomSchema.methods.saveWithReservation = async function () {
  await Allowance.initialize(this.organization, this.createdBy);
  this.allocationManaged = true;
  await this.constructor.db.transaction(async (session) => {
    await Allowance.change(this.organization, "reserve", this.createdBy, session);
    await this.save({ session });
  });
};

/**
 * Require that the organization can create another classroom; throws if not.
 */
classroomSchema.statics.requireCanCreateClassroom = async function ({
  organization,
}) {
  const decision = await this.canCreateClassroom({ organization });
  if (!decision.allowed) {
    throw makeLicensingError(
      "No classrooms available. Contact SCALE to add classrooms.",
      402,
      "CLASSROOM_LIMIT_REACHED",
      decision,
    );
  }
  return decision;
};

/**
 * Summarize seat claims and roster seat status for a classroom.
 */
classroomSchema.statics.getClassroomSeatSummary = async function (classroomId) {
  const SeatClaim = require("../licensing/seatClaim.model");
  const RosterSeat = require("../licensing/rosterSeat.model");

  const [claimedSeats, rosterSeats] = await Promise.all([
    SeatClaim.countActiveClassroomClaims(classroomId),
    RosterSeat.find({ classroomId }).lean(),
  ]);

  return {
    claimedSeats,
    roster: {
      total: rosterSeats.length,
      reserved: rosterSeats.filter((seat) => seat.status === "reserved").length,
      claimed: rosterSeats.filter((seat) => seat.status === "claimed").length,
      revoked: rosterSeats.filter((seat) => seat.status === "revoked").length,
      invalid: rosterSeats.filter((seat) => seat.status === "invalid").length,
    },
  };
};

const Classroom = mongoose.model("Classroom", classroomSchema);

module.exports = Classroom;
