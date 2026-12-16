#!/usr/bin/env node
// No Mongoose connection, index creation, simulation workers or student names.
const { parseArgs } = require("node:util");
const { createHash } = require("node:crypto");
const { MongoClient, ObjectId } = require("mongodb");
const { calculateCell } = require("../services/grading/grading.rules");
const { previousPoints } = require("../services/grading/reconciliation");
const { getMongoUrl } = require("../lib/mongo-connection");
async function main() {
  const { values } = parseArgs({
    options: {
      database: { type: "string" },
      classroom: { type: "string" },
      organization: { type: "string" },
      name: { type: "string" },
    },
  });
  if (
    !values.database ||
    (!values.name && !(values.classroom && values.organization))
  ) {
    console.log(
      "Usage: node scripts/reconcile-historical-grades.js --database DB --organization ID --classroom ID (or --name EXACT_UNIQUE_TITLE)",
    );
    return;
  }
  const client = new MongoClient(getMongoUrl(), {
    maxPoolSize: 1,
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 8000,
  });
  try {
    const db = client.db(values.database);
    const query = values.name
      ? { name: values.name }
      : {
          _id: new ObjectId(values.classroom),
          organization: new ObjectId(values.organization),
        };
    const courses = await db
      .collection("classrooms")
      .find(query, { projection: { organization: 1 }, maxTimeMS: 5000 })
      .limit(2)
      .toArray();
    if (courses.length !== 1) {
      console.error("Expected one classroom. Matches:", courses.length);
      process.exitCode = 1;
      return;
    }
    const scope = {
      organization: courses[0].organization,
      classroomId: courses[0]._id,
    };
    const read = (name, filter, projection) =>
      db
        .collection(name)
        .find({ ...scope, ...filter }, { projection, maxTimeMS: 10000 })
        .sort({ _id: 1 })
        .toArray();
    const students = await read(
      "enrollments",
      { role: "member", isRemoved: false },
      { userId: 1, joinedAt: 1, createdDate: 1 },
    );
    const challenges = await read(
      "challenges",
      { week: { $ne: 0 } },
      {
        grading: 1,
        week: 1,
        isPublished: 1,
        publishAt: 1,
        submissionDeadlineAt: 1,
        closeSubmissionsAt: 1,
        isLockedForStudents: 1,
        isClosed: 1,
        missingSubmissionPolicy: 1,
      },
    );
    const key = (r) => r.userId + "." + r.challengeId;
    const pairs = (rows) => new Map(rows.map((r) => [key(r), r]));
    const adjustments = pairs(
      await read(
        "gradeadjustments",
        {},
        { userId: 1, challengeId: 1, mode: 1, points: 1 },
      ),
    );
    const exclusions = new Map(
      (await read("gradeexclusions", {}, { challengeId: 1, excluded: 1 })).map(
        (r) => [String(r.challengeId), r],
      ),
    );
    const now = new Date(),
      counts = {},
      before = createHash("sha256"),
      after = createHash("sha256");
    let differences = 0,
      graded = 0,
      previousEarned = 0,
      currentEarned = 0;
    for (let i = 0; i < students.length; i += 100) {
      const batch = students.slice(i, i + 100);
      const decisions = pairs(
        await read(
          "decisions",
          { userId: { $in: batch.map((s) => s.userId) } },
          {
            userId: 1,
            challengeId: 1,
            "generation.method": 1,
            studentSubmittedAt: 1,
            studentLastSubmittedAt: 1,
          },
        ),
      );
      for (const student of batch)
        for (const challenge of challenges) {
          student.joinedAt ||= student.createdDate;
          const pair = student.userId + "." + challenge._id;
          const cell = calculateCell({
            student,
            challenge,
            decision: decisions.get(pair),
            adjustment: adjustments.get(pair),
            exclusion: exclusions.get(String(challenge._id)),
            now,
          });
          const previous = previousPoints(cell, challenge, student, now);
          counts[cell.submissionEvidence] =
            (counts[cell.submissionEvidence] || 0) + 1;
          if (previous !== cell.effectivePoints) differences++;
          if (cell.includedInTotal) graded++;
          previousEarned += Math.round((previous || 0) * 100);
          currentEarned += Math.round((cell.effectivePoints || 0) * 100);
          before.update(JSON.stringify([pair, previous]));
          after.update(JSON.stringify([pair, cell.effectivePoints]));
        }
    }
    console.log(
      JSON.stringify(
        {
          evaluatedAt: now,
          enrollments: students.length,
          challenges: challenges.length,
          graded,
          counts,
          previousEarned: previousEarned / 100,
          currentEarned: currentEarned / 100,
          differences,
          before: before.digest("hex"),
          after: after.digest("hex"),
        },
        null,
        2,
      ),
    );
    if (differences) process.exitCode = 2;
  } finally {
    await client.close();
  }
}
main().catch((e) => {
  console.error(
    "Grade comparison failed",
    e.name,
    e.code || e.cause?.code || "",
  );
  process.exitCode = 1;
});
