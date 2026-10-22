const mongoose = require("mongoose");
const { z } = require("zod");
const Classroom = require("../../classroom/classroom.model");
const Enrollment = require("../../enrollment/enrollment.model");
const Member = require("../../members/member.model");
const Challenge = require("../../challenge/challenge.model");
const Decision = require("../../decision/decision.model");
const Ledger = require("../../ledger/ledger.model");
const Profile = require("../../profile/profile.model");
const ProfileType = require("../../profileType/profileType.model");
const Outcome = require("../../outcome/outcome.model");
const Definition = require("../../variableDefinition/variableDefinition.model");
const Variable = require("../../variableDefinition/variableValue.model");
const Metric = require("../../metricDefinition/metricDefinition.model");
const {
  serializeStudentLedgerEntry,
} = require("../../ledger/studentResultSerializer");
const { canStudentViewResults } = require("../../ledger/studentResultAccess");

const id = z.string().regex(/^[a-f\d]{24}$/i, "Invalid record ID");
const error = (message, statusCode = 400) =>
  Object.assign(new Error(message), { statusCode });
const oid = (value) => new mongoose.Types.ObjectId(String(value));
const filterOf = (scope) => ({
  organization: oid(scope.organization),
  classroomId: oid(scope.classroomId),
});
const scalar = z.union([
  z.string().max(2000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const valueMap = z
  .record(z.string().min(1).max(200), scalar)
  .refine((value) => Object.keys(value).length <= 100);
const draftSchema = z
  .object({ variables: valueMap, challengeVariableAnswers: valueMap })
  .strict();
const contextSchema = z
  .object({ challengeId: id.optional(), draft: draftSchema.optional() })
  .strict();
const pagination = {
  page: z.number().int().min(1).max(10000).optional(),
  limit: z.number().int().min(1).max(50).optional(),
};
const jsonPage = {
  page: { type: "integer", minimum: 1, maximum: 10000 },
  limit: { type: "integer", minimum: 1, maximum: 50 },
};
const jsonId = { type: "string", pattern: "^[a-fA-F0-9]{24}$" };
const challengeFields =
  "title description week isPublished publishAt submissionDeadlineAt isClosed isLockedForStudents feedbackReleaseMode isFeedbackReleased createdDate updatedDate";

async function assertStudent(scope) {
  const filter = filterOf(scope);
  const [classroom, enrollment, member] = await Promise.all([
    Classroom.exists({
      _id: filter.classroomId,
      organization: filter.organization,
    }),
    Enrollment.exists({
      ...filter,
      userId: scope.userId,
      role: "member",
      isRemoved: false,
    }),
    Member.exists({
      _id: scope.userId,
      "organizationMemberships.organizationId": filter.organization,
    }),
  ]);
  if (!classroom || !enrollment || !member)
    throw error("Active student enrollment is required", 403);
}

async function visibleRecords(scope) {
  const filter = filterOf(scope);
  const challenges = (
    await Challenge.find(filter)
      .select(challengeFields)
      .sort({ week: -1, createdDate: -1, _id: -1 })
      .lean()
  ).filter((challenge) => Challenge.isVisibleToStudents(challenge));
  const query = {
    ...filter,
    userId: scope.userId,
    challengeId: { $in: challenges.map((challenge) => challenge._id) },
  };
  const [decisions, ledgers] = await Promise.all([
    Decision.find(query).select("challengeId processingStatus").lean(),
    Ledger.find(query).select("challengeId").lean(),
  ]);
  const released = challenges.filter((challenge) =>
    canStudentViewResults(
      challenge,
      decisions.find(
        (value) => String(value.challengeId) === String(challenge._id),
      ),
      ledgers.find(
        (value) => String(value.challengeId) === String(challenge._id),
      ),
    ),
  );
  return {
    challenges,
    snapshot: {
      visible: challenges.map((c) => String(c._id)),
      released: released.map((c) => String(c._id)),
    },
  };
}
function hasSnapshotAccess(snapshot, current) {
  return Boolean(
    snapshot &&
      current &&
      ["visible", "released"].every(
        (key) =>
          Array.isArray(snapshot[key]) &&
          snapshot[key].every((id) => current[key].includes(id)),
      ),
  );
}
async function assertRunAccess(scope, run) {
  await assertStudent(scope);
  if (run) {
    const current = (await visibleRecords(scope)).snapshot;
    if (
      !hasSnapshotAccess(run.accessSnapshot, current) ||
      !hasSnapshotAccess(current, run.accessSnapshot)
    )
      throw error("Classroom visibility changed; start a new message", 403);
  }
}

function createTools(scope) {
  const filter = filterOf(scope);
  const own = { ...filter, userId: scope.userId };
  const source = (challenge) => ({
    kind: "round",
    id: String(challenge._id),
    label: challenge.title,
    href: `/challenges/${challenge._id}?classroomId=${scope.classroomId}`,
  });
  const envelope = (value, sources = []) => ({
    ...value,
    observedAt: new Date().toISOString(),
    sources,
  });
  const pageOf = (rows, args) => {
    const page = args.page || 1,
      limit = args.limit || 25;
    return {
      data: rows.slice((page - 1) * limit, page * limit),
      page,
      limit,
      total: rows.length,
      hasMore: page * limit < rows.length,
    };
  };
  async function round(challengeId) {
    const challenge = await Challenge.findOne({
      ...filter,
      _id: id.parse(challengeId),
    })
      .select(challengeFields)
      .lean();
    if (!challenge || !Challenge.isVisibleToStudents(challenge))
      throw error("Challenge not found", 404);
    return challenge;
  }
  async function definitions(challengeId, scopes, includeInactive = false) {
    return Definition.find({
      ...filter,
      appliesTo: { $in: scopes },
      ...(includeInactive ? {} : { isActive: true }),
      $or: [{ challengeId: null }, ...(challengeId ? [{ challengeId }] : [])],
    })
      .select(
        "key label description appliesTo dataType inputType options defaultValue min max required isActive",
      )
      .lean();
  }
  function safeDefinition(def) {
    // Select options can contain teacher-authored metadata: return display fields only.
    return {
      key: def.key,
      label: def.label,
      description: def.description,
      appliesTo: def.appliesTo,
      dataType: def.dataType,
      inputType: def.inputType,
      min: def.min,
      max: def.max,
      required: def.required,
      defaultValue: scalar.safeParse(def.defaultValue).success
        ? def.defaultValue
        : null,
      options: (def.options || []).map((option) =>
        scalar.safeParse(option).success
          ? option
          : {
              label: typeof option?.label === "string" ? option.label : "",
              value: scalar.safeParse(option?.value).success
                ? option.value
                : null,
            },
      ),
    };
  }
  function pickValues(values, defs) {
    const source =
      values instanceof Map ? Object.fromEntries(values) : values || {};
    return Object.fromEntries(
      defs
        .filter((def) => Object.hasOwn(source, def.key))
        .map((def) => [def.key, source[def.key]]),
    );
  }
  async function values(appliesTo, ownerId, defs) {
    const rows = await Variable.find({ ...filter, appliesTo, ownerId })
      .select("variableKey value")
      .lean();
    return pickValues(
      Object.fromEntries(rows.map((row) => [row.variableKey, row.value])),
      defs,
    );
  }
  async function metricDefinitions() {
    return Metric.find({ ...filter, isActive: true })
      .select(
        "key label description dataType format aggregation leaderboardSortDirection isPrimaryLeaderboardMetric displayIn sortOrder",
      )
      .lean();
  }
  const handlers = {
    async list_rounds(args) {
      const { challenges, snapshot } = await visibleRecords(scope);
      const defaultRound =
        challenges.find((c) => !c.isClosed && !c.isLockedForStudents) ||
        challenges.find((c) => snapshot.released.includes(String(c._id))) ||
        challenges[0];
      return envelope({
        ...pageOf(
          challenges.map((c) => ({
            id: String(c._id),
            title: c.title,
            week: c.week,
            isClosed: c.isClosed,
            resultCount: snapshot.released.includes(String(c._id)) ? 1 : 0,
          })),
          args,
        ),
        defaultRoundId: defaultRound ? String(defaultRound._id) : null,
      });
    },
    async get_round({ challengeId }) {
      const challenge = await round(challengeId);
      const defs = await definitions(challengeId, ["challenge", "decision"]);
      return envelope(
        {
          round: {
            id: String(challenge._id),
            title: challenge.title,
            description: challenge.description,
            week: challenge.week,
            isClosed: challenge.isClosed,
            isLockedForStudents: challenge.isLockedForStudents,
            publishAt: challenge.publishAt,
            submissionDeadlineAt: challenge.submissionDeadlineAt,
            variableDefinitions: defs.map(safeDefinition),
            variables: await values(
              "challenge",
              challenge._id,
              defs.filter((d) => d.appliesTo === "challenge"),
            ),
          },
        },
        [source(challenge)],
      );
    },
    async get_my_profile() {
      const profile = await Profile.findOne(own)
        .select("shopName shopDescription shopLocation profileType")
        .lean();
      if (!profile) return envelope({ profile: null });
      const [type, defs] = await Promise.all([
        profile.profileType
          ? ProfileType.findOne({ ...filter, _id: profile.profileType })
              .select("key label")
              .lean()
          : null,
        definitions(null, ["profile", "profileType"]),
      ]);
      return envelope({
        profile: {
          shopName: profile.shopName,
          shopDescription: profile.shopDescription,
          shopLocation: profile.shopLocation,
          profileType: type ? { key: type.key, label: type.label } : null,
          variables: await values("profile", profile._id, defs),
          profileTypeVariables: type
            ? await values("profileType", type._id, defs)
            : {},
          variableDefinitions: defs.map(safeDefinition),
        },
      });
    },
    async get_my_decisions(args) {
      const { challenges } = await visibleRecords(scope);
      if (args.challengeId) await round(args.challengeId);
      const selected = args.challengeId
        ? challenges.filter((c) => String(c._id) === args.challengeId)
        : challenges;
      const page = pageOf(selected, args);
      const data = await Promise.all(
        page.data.map(async (challenge) => {
          const [decision, ledger, defs, metrics] = await Promise.all([
            Decision.findOne({ ...own, challengeId: challenge._id })
              .select("submittedAt processingStatus challengeVariableAnswers")
              .lean(),
            Ledger.findOne({ ...own, challengeId: challenge._id })
              .select(
                "challengeId decisionId metrics summary randomEvent studentFeedback calculationContext createdDate updatedDate overridden",
              )
              .lean(),
            definitions(
              challenge._id,
              ["challenge", "decision", "profile", "profileType", "outcome"],
              true,
            ),
            metricDefinitions(),
          ]);
          let result = null;
          if (canStudentViewResults(challenge, decision, ledger)) {
            const outcome = await Outcome.findOne({
              ...filter,
              challengeId: challenge._id,
            })
              .select("notes")
              .lean();
            const raw = ledger.calculationContext || {};
            const safeLedger = {
              ...ledger,
              calculationContext: {
                priorMetrics: pickValues(raw.priorMetrics, metrics),
                profileVariables: pickValues(
                  raw.profileVariables,
                  defs.filter((d) =>
                    ["profile", "profileType"].includes(d.appliesTo),
                  ),
                ),
                challengeVariables: pickValues(
                  raw.challengeVariables,
                  defs.filter((d) => d.appliesTo === "challenge"),
                ),
                decisionVariables: pickValues(
                  raw.decisionVariables,
                  defs.filter((d) => d.appliesTo === "decision"),
                ),
                outcomeVariables: pickValues(
                  raw.outcomeVariables,
                  defs.filter((d) => d.appliesTo === "outcome"),
                ),
              },
              metrics: pickValues(ledger.metrics, metrics),
            };
            result = serializeStudentLedgerEntry(safeLedger, {
              outcomeNotes: outcome?.notes || "",
              variableDefinitions: defs,
              metricDefinitions: metrics,
            });
          }
          return {
            roundId: String(challenge._id),
            title: challenge.title,
            decision: decision
              ? {
                  submittedAt: decision.submittedAt,
                  processingStatus: decision.processingStatus,
                  variables: await values(
                    "decision",
                    decision._id,
                    defs.filter((d) => d.appliesTo === "decision"),
                  ),
                  challengeVariableAnswers: pickValues(
                    decision.challengeVariableAnswers,
                    defs.filter((d) => d.appliesTo === "challenge"),
                  ),
                }
              : null,
            result,
            resultStatus: result ? "available" : "not_available",
            metricDefinitions: metrics.map((d) => ({
              key: d.key,
              label: d.label,
              format: d.format,
              better: d.leaderboardSortDirection === "asc" ? "lower" : "higher",
            })),
          };
        }),
      );
      return envelope({ ...page, data }, page.data.map(source));
    },
    async get_classroom_context() {
      // Use precisely the existing student dashboard, never the teacher aggregate.
      const dashboard = await Classroom.getStudentDashboard(
        scope.classroomId,
        scope.organization,
        scope.userId,
      );
      const { snapshot } = await visibleRecords(scope);
      const stats = dashboard.classStatistics;
      // Match StudentDashboardInsights' four comparison cards. Other numeric
      // metrics in the dashboard response are not additional class comparisons.
      const numeric = dashboard.metricDefinitions.filter(
        (d) => d.dataType === "number",
      );
      const kpis = numeric
        .filter((d) => d.isActive !== false && d.displayIn?.kpi)
        .sort(
          (a, b) =>
            (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
            (a.label || "").localeCompare(b.label || ""),
        );
      const comparisons = (kpis.length ? kpis : numeric).slice(0, 4);
      return envelope(
        {
          classroom: {
            name: dashboard.className,
            description: dashboard.classDescription,
          },
          classStatistics:
            stats && snapshot.released.includes(String(stats.challengeId))
              ? {
                  challengeId: String(stats.challengeId),
                  title: stats.title,
                  participantCount: stats.participantCount,
                  rank: stats.rank,
                  averages: pickValues(stats.averages, comparisons),
                  studentMetrics: pickValues(stats.studentMetrics, comparisons),
                  metricDefinitions: comparisons.map((d) => ({
                    key: d.key,
                    label: d.label,
                    format: d.format,
                    better:
                      d.leaderboardSortDirection === "asc" ? "lower" : "higher",
                  })),
                  leaderboardMetric: stats.leaderboardMetric,
                }
              : null,
          note: "Class comparisons are limited to the latest released round shown on your student dashboard. Individual classmates' records are unavailable.",
        },
        [
          {
            kind: "classroom",
            label: "Student dashboard",
            href: `/?classroomId=${scope.classroomId}`,
          },
        ],
      );
    },
  };
  const definitionsList = [
    [
      "list_rounds",
      "List only challenges visible to this student; resultCount is 1 only for this student's released result.",
      z.object(pagination).strict(),
      jsonPage,
      [],
    ],
    [
      "get_round",
      "Read published challenge instructions, deadlines and student-facing variable definitions, types, options and constraints.",
      z.object({ challengeId: id }).strict(),
      { challengeId: jsonId },
      ["challengeId"],
    ],
    [
      "get_my_profile",
      "Read the authenticated student's own store and its configured constraints.",
      z.object({}).strict(),
      {},
      [],
    ],
    [
      "get_my_decisions",
      "Read this student's own recorded decisions and released results. Missing or unreleased results are omitted. Paginate history.",
      z.object({ ...pagination, challengeId: id.optional() }).strict(),
      { ...jsonPage, challengeId: jsonId },
      [],
    ],
    [
      "get_classroom_context",
      "Read classroom description and the class averages and own rank already available on this student's dashboard. No peer records.",
      z.object({}).strict(),
      {},
      [],
    ],
  ];
  return {
    definitions: definitionsList.map(
      ([name, description, , properties, required]) => ({
        type: "function",
        name,
        description,
        parameters: {
          type: "object",
          properties,
          required,
          additionalProperties: false,
        },
      }),
    ),
    async execute(name, args) {
      await assertStudent(scope);
      const definition = definitionsList.find((d) => d[0] === name);
      if (!definition) throw error("Tool is not permitted");
      return handlers[name](definition[2].parse(args));
    },
    async validateContext(input) {
      const context = contextSchema.parse(input);
      const challenge = context.challengeId
        ? await round(context.challengeId)
        : null;
      if (context.draft) {
        if (!challenge || challenge.isClosed || challenge.isLockedForStudents)
          throw error("Draft sharing requires an open challenge");
        if (Buffer.byteLength(JSON.stringify(context.draft)) > 32000)
          throw error("Draft is too large");
        const defs = await definitions(challenge._id, [
          "decision",
          "challenge",
        ]);
        for (const [key, appliesTo] of [
          ["variables", "decision"],
          ["challengeVariableAnswers", "challenge"],
        ]) {
          const allowed = new Set(
            defs.filter((d) => d.appliesTo === appliesTo).map((d) => d.key),
          );
          if (Object.keys(context.draft[key]).some((key) => !allowed.has(key)))
            throw error(
              "Draft contains fields that are not available in this challenge",
            );
        }
      }
      return context;
    },
  };
}
module.exports = {
  createTools,
  assertStudent,
  assertRunAccess,
  visibleRecords,
  hasSnapshotAccess,
  contextSchema,
  error,
  id,
};
