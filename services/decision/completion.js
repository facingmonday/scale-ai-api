const labels = {
  UPCOMING: "Upcoming",
  PENDING: "Not yet submitted",
  OVERDUE: "Overdue",
  COMPLETED: "Completed",
  NOT_COMPLETED: "Not completed",
  NOT_APPLICABLE: "Not applicable",
};

// October clients persisted neither tracking field. New writes explicitly
// store null for automatic work. Preserve that distinction even on hydration.
function evidence(decision) {
  if (!decision) return "NONE";
  if (
    decision.studentSubmittedAt &&
    Number.isFinite(+new Date(decision.studentSubmittedAt))
  )
    return "VERIFIED";
  const method =
    decision.submissionEvidence === "LEGACY_UNKNOWN"
      ? null
      : decision.generation?.method;
  if (method && method !== "MANUAL") return "AUTOMATED";
  if (
    decision._id &&
    decision.studentSubmittedAt === undefined &&
    decision.studentLastSubmittedAt === undefined
  )
    return method === "MANUAL" ? "LEGACY_MANUAL" : "LEGACY_UNKNOWN";
  return "UNKNOWN";
}
const submittedQuery = {
  $or: [
    { studentSubmittedAt: { $type: "date" } },
    {
      studentSubmittedAt: { $exists: false },
      studentLastSubmittedAt: { $exists: false },
      "generation.method": { $in: ["MANUAL", null] },
    },
  ],
};
function hasStudentSubmission(decision) {
  return ["VERIFIED", "LEGACY_MANUAL", "LEGACY_UNKNOWN"].includes(
    evidence(decision),
  );
}

// The deadline governs eligibility and grades. Only a real lock ends submission.
function completion(challenge, decision, student, now = new Date()) {
  const completedByStudent = hasStudentSubmission(decision);
  const due = challenge.submissionDeadlineAt || challenge.closeSubmissionsAt;
  const joined = student?.joinedAt || student?.createdDate;
  const removed = student?.isRemoved && student.removedAt;
  let completionStatus;
  if (challenge.week === 0) completionStatus = "NOT_APPLICABLE";
  else if (
    !challenge.isPublished ||
    (challenge.publishAt && new Date(challenge.publishAt) > now)
  )
    completionStatus = "UPCOMING";
  else if (completedByStudent) completionStatus = "COMPLETED";
  else if (
    (due && joined && new Date(due) < new Date(joined)) ||
    (removed &&
      ((due && new Date(due) > new Date(removed)) ||
        (challenge.publishAt &&
          new Date(challenge.publishAt) > new Date(removed))))
  )
    completionStatus = "NOT_APPLICABLE";
  else if (challenge.isClosed || challenge.isLockedForStudents)
    completionStatus = "NOT_COMPLETED";
  else if (due && new Date(due) <= now) completionStatus = "OVERDUE";
  else completionStatus = "PENDING";
  return {
    completionStatus,
    submissionEvidence: evidence(decision),
    completedByStudent,
    studentSubmittedAt: decision?.studentSubmittedAt || null,
    studentLastSubmittedAt: decision?.studentLastSubmittedAt || null,
  };
}

function submissionStatus(challenge, decision, student) {
  const result = completion(challenge, decision, student);
  return {
    ...result,
    submitted: result.completedByStudent,
    submittedAt: result.studentSubmittedAt,
    generationMethod: decision?.generation?.method || null,
  };
}

function csvCompletion(data) {
  return [
    labels[data.completionStatus],
    data.completedByStudent ? "Yes" : "No",
    data.studentSubmittedAt
      ? new Date(data.studentSubmittedAt).toISOString()
      : "",
  ];
}

async function roster(challenge, decisions, populate = false) {
  const Enrollment = require("../enrollment/enrollment.model");
  const scope = {
    organization: challenge.organization,
    classroomId: challenge.classroomId,
  };
  const query = Enrollment.find({
    ...scope,
    role: "member",
    isRemoved: false,
  }).select("userId joinedAt createdDate studentId");
  if (populate)
    query.populate({
      path: "userId",
      select: "_id clerkUserId firstName lastName maskedEmail",
      transform: (member, id) => member || { _id: id },
    });
  const [students, records] = await Promise.all([
    query.lean(),
    decisions ??
      require("./decision.model")
        .find({ ...scope, challengeId: challenge._id })
        .select(
          "userId studentSubmittedAt studentLastSubmittedAt generation.method",
        )
        .lean(),
  ]);
  const key = (row) => String(row.userId?._id || row.userId);
  const byUser = new Map(records.map((d) => [key(d), d]));
  const now = new Date();
  return students.map((student) => {
    const decision = byUser.get(key(student));
    return {
      student,
      decision,
      ...completion(challenge, decision, student, now),
    };
  });
}

async function participation(challenge, decisions) {
  const rows = await roster(challenge, decisions);
  const eligible = rows.filter((r) => r.completionStatus !== "NOT_APPLICABLE");
  const missing = eligible.filter((r) => !r.completedByStudent);
  return {
    totalEnrolled: eligible.length,
    submittedCount: eligible.length - missing.length,
    missingCount: missing.length,
    missingUserIds: missing.map((r) => r.student.userId),
  };
}

module.exports = {
  completion,
  submissionStatus,
  hasStudentSubmission,
  evidence,
  submittedQuery,
  csvCompletion,
  roster,
  participation,
};

// Precompute each challenge's open/closed state once. The two student-specific
// overrides must run in Mongo before the search facet counts and pages rows.
module.exports.searchStages = async function searchStages(scope, filters) {
  const Challenge = require("../challenge/challenge.model");
  const Decision = require("./decision.model");
  const selected = filters.find(
    (f) => f.challengeId?._bsontype === "ObjectId",
  )?.challengeId;
  const challenges = await Challenge.find({
    ...scope,
    week: { $ne: 0 },
    ...(selected && { _id: selected }),
  })
    .select(
      "isPublished publishAt isClosed isLockedForStudents submissionDeadlineAt closeSubmissionsAt",
    )
    .lean();
  const now = new Date();
  const states = challenges.map((challenge) => ({
    id: challenge._id,
    due: challenge.submissionDeadlineAt || challenge.closeSubmissionsAt || null,
    status: completion(challenge, null, null, now).completionStatus,
  }));
  return [
    { $match: { ...scope, role: "member", isRemoved: false } },
    {
      $project: {
        userId: 1,
        joinedAt: { $ifNull: ["$joinedAt", "$createdDate"] },
        challenges: { $literal: states },
      },
    },
    { $unwind: "$challenges" },
    {
      $lookup: {
        from: Decision.collection.name,
        let: { student: "$userId", challenge: "$challenges.id" },
        pipeline: [
          {
            $match: {
              ...scope,
              $expr: {
                $and: [
                  { $eq: ["$userId", "$$student"] },
                  { $eq: ["$challengeId", "$$challenge"] },
                ],
              },
            },
          },
          { $limit: 1 },
        ],
        as: "decisions",
      },
    },
    {
      $replaceWith: {
        $mergeObjects: [
          {
            ...scope,
            _id: null,
            userId: "$userId",
            challengeId: "$challenges.id",
            joinedAt: "$joinedAt",
            state: "$challenges",
          },
          { $first: "$decisions" },
        ],
      },
    },
    {
      $set: {
        completionStatus: {
          $switch: {
            branches: [
              {
                case: { $eq: ["$state.status", "UPCOMING"] },
                then: "UPCOMING",
              },
              {
                case: {
                  $or: [
                    { $eq: [{ $type: "$studentSubmittedAt" }, "date"] },
                    {
                      $and: [
                        { $ne: ["$_id", null] },
                        { $eq: [{ $type: "$studentSubmittedAt" }, "missing"] },
                        {
                          $eq: [
                            { $type: "$studentLastSubmittedAt" },
                            "missing",
                          ],
                        },
                        {
                          $in: [
                            { $ifNull: ["$generation.method", null] },
                            ["MANUAL", null],
                          ],
                        },
                      ],
                    },
                  ],
                },
                then: "COMPLETED",
              },
              {
                case: {
                  $and: ["$state.due", { $gt: ["$joinedAt", "$state.due"] }],
                },
                then: "NOT_APPLICABLE",
              },
            ],
            default: "$state.status",
          },
        },
      },
    },
  ];
};
