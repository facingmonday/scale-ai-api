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
const Metric = require("../../metricDefinition/metricDefinition.model");
const Variable = require("../../variableDefinition/variableValue.model");
const Definition = require("../../variableDefinition/variableDefinition.model");
const Debrief = require("../../challenge/lib/challengeDebriefService");
const Completion = require("../../job/ledgerCompletionEvent.model");

const id = z.string().regex(/^[a-f\d]{24}$/i, "Invalid record ID");
const pagination = {
  page: z.number().int().min(1).max(10000).optional(),
  limit: z.number().int().min(1).max(50).optional(),
};
const jsonId = { type: "string", pattern: "^[a-fA-F0-9]{24}$" };
const jsonPage = {
  page: { type: "integer", minimum: 1, maximum: 10000 },
  limit: { type: "integer", minimum: 1, maximum: 50 },
};
const objectId = (value) => new mongoose.Types.ObjectId(String(value));
function error(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}
function pageInfo(args) {
  return { page: args.page || 1, limit: args.limit || 25 };
}
function resultPage(data, total, args) {
  const { page, limit } = pageInfo(args);
  return { data, total, page, limit, hasMore: page * limit < total };
}
const regexEscape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function assertTeacher(scope) {
  const [classroom, enrollment, member] = await Promise.all([
    Classroom.exists({
      _id: scope.classroomId,
      organization: scope.organization,
    }),
    Enrollment.exists({
      classroomId: scope.classroomId,
      organization: scope.organization,
      userId: scope.userId,
      role: "admin",
      isRemoved: false,
    }),
    Member.exists({
      _id: scope.userId,
      organizationMemberships: {
        $elemMatch: { organizationId: scope.organization, role: "org:admin" },
      },
    }),
  ]);
  if (!classroom || !enrollment || !member)
    throw error("Teacher access to this classroom is required", 403);
}

function createTools(scope) {
  const filter = {
    organization: objectId(scope.organization),
    classroomId: objectId(scope.classroomId),
  };
  const reference = (kind, recordId, label) => ({
    kind,
    id: String(recordId),
    label,
    href: `/${kind === "round" ? "challenges" : "students"}/${recordId}?classroomId=${scope.classroomId}`,
  });
  const envelope = (data, sources = []) => ({
    ...data,
    observedAt: new Date().toISOString(),
    sources,
  });
  async function round(challengeId) {
    const value = await Challenge.findOne({
      ...filter,
      _id: id.parse(challengeId),
    })
      .select(
        "classroomId organization title description week isClosed isPublished processingRun createdDate updatedDate",
      )
      .lean();
    if (!value) throw error("Round not found in this classroom", 404);
    return value;
  }
  async function student(studentId) {
    const enrollment = await Enrollment.findOne({
      ...filter,
      userId: id.parse(studentId),
      role: "member",
      isRemoved: false,
    }).lean();
    if (!enrollment) throw error("Student not found in this classroom", 404);
    const member = await Member.findOne({
      _id: enrollment.userId,
      "organizationMemberships.organizationId": filter.organization,
    })
      .select("firstName lastName")
      .lean();
    if (!member) throw error("Student not found in this organization", 404);
    return {
      id: String(member._id),
      name: `${member.firstName || ""} ${member.lastName || ""}`.trim(),
      studentNumber: enrollment.studentId || null,
    };
  }
  async function variables(appliesTo, ownerId) {
    const [values, definitions] = await Promise.all([
      Variable.find({ ...filter, appliesTo, ownerId })
        .select("variableKey value")
        .lean(),
      Definition.find({ ...filter, appliesTo, isActive: true })
        .select("key label dataType")
        .lean(),
    ]);
    return definitions.map((definition) => ({
      key: definition.key,
      label: definition.label,
      value:
        values.find((value) => value.variableKey === definition.key)?.value ??
        null,
    }));
  }
  const handlers = {
    async list_rounds(args) {
      const { page, limit } = pageInfo(args);
      const [rounds, total] = await Promise.all([
        Challenge.find(filter)
          .select("title week isClosed isPublished createdDate")
          .sort({ week: -1, createdDate: -1, _id: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Challenge.countDocuments(filter),
      ]);
      const counts = await Ledger.aggregate([
        {
          $match: { ...filter, challengeId: { $in: rounds.map((r) => r._id) } },
        },
        { $group: { _id: "$challengeId", count: { $sum: 1 } } },
      ]);
      const defaults =
        page === 1
          ? await Challenge.aggregate([
              { $match: filter },
              { $sort: { week: -1, createdDate: -1, _id: -1 } },
              {
                $lookup: {
                  from: Ledger.collection.name,
                  let: { round: "$_id" },
                  pipeline: [
                    {
                      $match: {
                        ...filter,
                        $expr: { $eq: ["$challengeId", "$$round"] },
                      },
                    },
                    { $limit: 1 },
                    { $project: { _id: 1 } },
                  ],
                  as: "results",
                },
              },
              { $match: { "results.0": { $exists: true } } },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ])
          : [];
      return envelope({
        ...resultPage(
          rounds.map((r) => ({
            id: String(r._id),
            title: r.title,
            week: r.week,
            isClosed: r.isClosed,
            resultCount:
              counts.find((c) => String(c._id) === String(r._id))?.count || 0,
          })),
          total,
          args,
        ),
        defaultRoundId: defaults[0] ? String(defaults[0]._id) : null,
      });
    },
    async get_round({ challengeId }) {
      const value = await round(challengeId);
      const [readiness, inputs] = await Promise.all([
        Completion.evaluateChallenge(value._id),
        variables("challenge", value._id),
      ]);
      return envelope(
        {
          round: {
            id: String(value._id),
            title: value.title,
            description: value.description,
            week: value.week,
            isClosed: value.isClosed,
            variables: inputs,
          },
          readiness: {
            ...readiness,
            ready: Boolean(value.isClosed && readiness.ready),
          },
        },
        [reference("round", value._id, value.title)],
      );
    },
    async search_students(args) {
      const { page, limit } = pageInfo(args);
      if (args.studentId)
        return envelope(resultPage([await student(args.studentId)], 1, args));
      const pipeline = [
        { $match: { ...filter, role: "member", isRemoved: false } },
        {
          $lookup: {
            from: Member.collection.name,
            localField: "userId",
            foreignField: "_id",
            as: "member",
          },
        },
        { $unwind: "$member" },
        {
          $match: {
            "member.organizationMemberships.organizationId":
              filter.organization,
          },
        },
        {
          $set: {
            name: {
              $trim: {
                input: {
                  $concat: [
                    { $ifNull: ["$member.firstName", ""] },
                    " ",
                    { $ifNull: ["$member.lastName", ""] },
                  ],
                },
              },
            },
          },
        },
      ];
      if (args.query)
        pipeline.push({
          $match: {
            $or: [
              { name: { $regex: regexEscape(args.query), $options: "i" } },
              { studentId: { $regex: regexEscape(args.query), $options: "i" } },
            ],
          },
        });
      pipeline.push({
        $facet: {
          data: [
            { $sort: { name: 1, userId: 1 } },
            { $skip: (page - 1) * limit },
            { $limit: limit },
            {
              $project: {
                _id: 0,
                id: { $toString: "$userId" },
                name: 1,
                studentNumber: "$studentId",
              },
            },
          ],
          count: [{ $count: "total" }],
        },
      });
      const [result] = await Enrollment.aggregate(pipeline);
      return envelope(
        resultPage(result.data, result.count[0]?.total || 0, args),
      );
    },
    async get_student_results(args) {
      const person = await student(args.studentId);
      if (args.challengeId) await round(args.challengeId);
      const query = {
        ...filter,
        userId: objectId(args.studentId),
        ...(args.challengeId
          ? { challengeId: objectId(args.challengeId) }
          : { challengeId: { $ne: null } }),
      };
      const { page, limit } = pageInfo(args);
      // Page decisions, including those with no ledger result yet.
      const [decisions, total, profile] = await Promise.all([
        Decision.find(query)
          .select(
            "challengeId submittedAt processingStatus challengeVariableAnswers generation.method",
          )
          .sort({ submittedAt: -1, _id: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Decision.countDocuments(query),
        Profile.findOne({ ...filter, userId: args.studentId })
          .select("shopName profileType")
          .lean(),
      ]);
      const rows = await Promise.all(
        decisions.map(async (decision) => {
          const [value, inputs, challenge] = await Promise.all([
            Ledger.findOne({
              ...filter,
              userId: args.studentId,
              challengeId: decision.challengeId,
            })
              .select(
                "metrics summary randomEvent calculationContext.decisionVariables updatedDate",
              )
              .lean(),
            variables("decision", decision._id),
            round(String(decision.challengeId)),
          ]);
          return {
            roundId: String(challenge._id),
            roundTitle: challenge.title,
            submittedAt: decision.submittedAt,
            processingStatus: decision.processingStatus,
            generation: decision.generation?.method,
            decisionVariables: inputs,
            challengeVariableAnswers: decision.challengeVariableAnswers,
            result: value
              ? {
                  metrics: value.metrics,
                  summary: value.summary,
                  randomEvent: value.randomEvent,
                  decisionVariablesAtCalculation:
                    value.calculationContext?.decisionVariables,
                  updatedAt: value.updatedDate,
                }
              : null,
          };
        }),
      );
      const profileType = profile?.profileType
        ? await ProfileType.findOne({ ...filter, _id: profile.profileType })
            .select("key label")
            .lean()
        : null;
      const profileVariables = profile
        ? await variables("profile", profile._id)
        : [];
      return envelope(
        {
          student: person,
          profile: {
            shopName: profile?.shopName,
            profileType: profileType
              ? { key: profileType.key, label: profileType.label }
              : null,
            variables: profileVariables,
          },
          ...resultPage(rows, total, args),
        },
        [
          reference("student", person.id, person.name),
          ...rows.map((r) => reference("round", r.roundId, r.roundTitle)),
        ],
      );
    },
    async get_round_summary({ challengeId }) {
      const value = await round(challengeId);
      const [aggregate, definitions, readiness, enrolled, submissions] =
        await Promise.all([
          Debrief.buildAnonymousAggregate({
            challenge: value,
            organizationId: filter.organization,
          }),
          Metric.find({ ...filter, isActive: true, dataType: "number" })
            .select(
              "key label leaderboardSortDirection isPrimaryLeaderboardMetric displayIn sortOrder",
            )
            .lean(),
          Completion.evaluateChallenge(value._id),
          Enrollment.countDocuments({
            ...filter,
            role: "member",
            isRemoved: false,
          }),
          Decision.countDocuments({ ...filter, challengeId: value._id }),
        ]);
      return envelope(
        {
          roundId: String(value._id),
          roundTitle: value.title,
          ...aggregate,
          enrolledStudents: enrolled,
          submittedStudents: submissions,
          readiness: {
            ...readiness,
            ready: Boolean(value.isClosed && readiness.ready),
          },
          metricDefinitions: definitions.map((d) => ({
            key: d.key,
            label: d.label,
            better: d.leaderboardSortDirection === "asc" ? "lower" : "higher",
          })),
        },
        [reference("round", value._id, value.title)],
      );
    },
    async compare_students(args) {
      const value = await round(args.challengeId);
      const definitions = await Metric.find({
        ...filter,
        isActive: true,
        dataType: "number",
      }).lean();
      const metric = args.metricKey
        ? definitions.find((d) => d.key === args.metricKey)
        : Metric.selectLeaderboardDefinition(definitions);
      if (args.metricKey && !metric) throw error("Unknown classroom metric");
      const { page, limit } = pageInfo(args);
      const lookup = (model, as) => ({
        $lookup: {
          from: model.collection.name,
          let: { student: "$userId" },
          pipeline: [
            {
              $match: {
                ...filter,
                challengeId: value._id,
                $expr: { $eq: ["$userId", "$$student"] },
              },
            },
            {
              $project:
                as === "ledger" ? { metrics: 1 } : { processingStatus: 1 },
            },
          ],
          as,
        },
      });
      const pipeline = [
        { $match: { ...filter, role: "member", isRemoved: false } },
        {
          $lookup: {
            from: Member.collection.name,
            localField: "userId",
            foreignField: "_id",
            as: "member",
          },
        },
        { $unwind: "$member" },
        {
          $match: {
            "member.organizationMemberships.organizationId":
              filter.organization,
          },
        },
        lookup(Decision, "decision"),
        lookup(Ledger, "ledger"),
        {
          $set: {
            result: { $arrayElemAt: ["$ledger", 0] },
            submission: { $arrayElemAt: ["$decision", 0] },
          },
        },
      ];
      if (metric)
        pipeline.push({
          $set: {
            metricValue: {
              $convert: {
                input: {
                  $getField: { field: metric.key, input: "$result.metrics" },
                },
                to: "double",
                onError: null,
                onNull: null,
              },
            },
          },
        });
      pipeline.push({
        $set: {
          missingResult: {
            $cond: [{ $eq: [{ $ifNull: ["$metricValue", null] }, null] }, 1, 0],
          },
        },
      });
      const direction = metric?.leaderboardSortDirection === "asc" ? 1 : -1;
      const sort =
        metric && args.order !== "name"
          ? {
              missingResult: 1,
              metricValue: args.order === "stronger" ? direction : -direction,
              userId: 1,
            }
          : { "member.lastName": 1, "member.firstName": 1, userId: 1 };
      pipeline.push({
        $facet: {
          data: [
            { $sort: sort },
            { $skip: (page - 1) * limit },
            { $limit: limit },
            {
              $project: {
                _id: 0,
                studentId: { $toString: "$userId" },
                firstName: "$member.firstName",
                lastName: "$member.lastName",
                submitted: { $gt: [{ $size: "$decision" }, 0] },
                hasResult: { $gt: [{ $size: "$ledger" }, 0] },
                processingStatus: "$submission.processingStatus",
                metrics: "$result.metrics",
                metricValue: 1,
              },
            },
          ],
          count: [{ $count: "total" }],
        },
      });
      const [result] = await Enrollment.aggregate(pipeline);
      return envelope(
        {
          ...resultPage(result.data, result.count[0]?.total || 0, args),
          metric: metric
            ? {
                key: metric.key,
                label: metric.label,
                better: direction === 1 ? "lower" : "higher",
              }
            : null,
          note: "Ordering is a comparison, not a diagnosis. Missing results are listed after numeric results.",
        },
        [reference("round", value._id, value.title)],
      );
    },
  };
  const definitions = [
    [
      "list_rounds",
      "List classroom rounds, newest first, including result counts.",
      z.object(pagination).strict(),
      jsonPage,
      [],
    ],
    [
      "get_round",
      "Read a round's scenario, variables and processing readiness.",
      z.object({ challengeId: id }).strict(),
      { challengeId: jsonId },
      ["challengeId"],
    ],
    [
      "search_students",
      "Search enrolled students by name or student number. Clarify multiple matches; never guess an identity.",
      z
        .object({
          ...pagination,
          query: z.string().max(80).optional(),
          studentId: id.optional(),
        })
        .strict(),
      {
        ...jsonPage,
        query: { type: "string", maxLength: 80 },
        studentId: jsonId,
      },
      [],
    ],
    [
      "get_student_results",
      "Read a student's decisions and results for one round or across rounds, including missing results.",
      z
        .object({ ...pagination, studentId: id, challengeId: id.optional() })
        .strict(),
      { ...jsonPage, studentId: jsonId, challengeId: jsonId },
      ["studentId"],
    ],
    [
      "get_round_summary",
      "Calculate anonymized class and profile-type statistics and decision patterns for a debrief. Includes readiness and metric direction.",
      z.object({ challengeId: id }).strict(),
      { challengeId: jsonId },
      ["challengeId"],
    ],
    [
      "compare_students",
      "Compare all enrolled students in a round by a configured metric, with pagination and missing-submission indicators. Default: weaker results first.",
      z
        .object({
          ...pagination,
          challengeId: id,
          metricKey: z.string().max(100).optional(),
          order: z.enum(["stronger", "weaker", "name"]).optional(),
        })
        .strict(),
      {
        ...jsonPage,
        challengeId: jsonId,
        metricKey: { type: "string" },
        order: { type: "string", enum: ["stronger", "weaker", "name"] },
      },
      ["challengeId"],
    ],
  ];
  return {
    definitions: definitions.map(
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
      await assertTeacher(scope);
      const definition = definitions.find((d) => d[0] === name);
      if (!definition) throw error("Tool is not permitted");
      return handlers[name](definition[2].parse(args));
    },
    validateContext: async (context) => {
      if (context.challengeId) await round(context.challengeId);
      if (context.studentId) await student(context.studentId);
    },
  };
}
module.exports = { createTools, assertTeacher, error, id };
