const test = require("node:test");
const assert = require("node:assert/strict");
const { setupTestDb, teardownTestDb, mongoose } = require("../../test/helpers/db");
const Job = require("./job.model");
const {
  dispatchRecoveryFilter,
  dispatchRecoveryIndex,
  RECOVERY_QUERY_MAX_TIME_MS,
} = require("./lib/recoveryQueries");

function stages(plan) {
  if (!plan || typeof plan !== "object") return [];
  return [plan, ...Object.values(plan).flatMap(stages)];
}

function assertBoundedPlan(explain, maxDocuments) {
  const nodes = stages(explain.queryPlanner.winningPlan);
  assert.ok(!nodes.some(({ stage }) => stage === "COLLSCAN"), JSON.stringify(explain.queryPlanner));
  assert.ok(nodes.some(({ indexName }) => indexName === dispatchRecoveryIndex.options.name));
  assert.ok(explain.executionStats.totalDocsExamined <= maxDocuments,
    `Examined ${explain.executionStats.totalDocsExamined} documents`);
  assert.ok(explain.executionStats.totalKeysExamined <= maxDocuments + 5,
    `Examined ${explain.executionStats.totalKeysExamined} keys`);
}

test("recovery uses a small active-work index and excludes completed history", async (t) => {
  await setupTestDb();
  t.after(teardownTestDb);
  await Job.init();
  const id = () => new mongoose.Types.ObjectId();
  const classroomId = id();
  const organization = id();
  function job(overrides = {}) {
    return {
      _id: id(), classroomId, organization, challengeId: id(), userId: id(),
      purpose: "standard", dryRun: false, simulationMode: "direct",
      status: "completed", dispatchReserved: false, ...overrides,
    };
  }
  const pending = job({ status: "pending" });
  const running = job({ status: "running", simulationMode: "batch" });
  const reserved = job({ status: "completed", dispatchReserved: true });
  const failedReserved = job({ status: "failed", dispatchReserved: true });
  const legacy = job({ status: "pending" });
  delete legacy.purpose;
  const replacement = job({ purpose: "replacement", status: "pending" });
  const reservedReplacement = job({ purpose: "replacement", dispatchReserved: true });
  const expected = [pending, running, reserved, failedReserved, legacy];
  await Job.collection.insertMany([
    ...Array.from({ length: 6_627 }, () => job()),
    ...expected, replacement, reservedReplacement,
    job({ status: "failed" }), job({ status: "cancelled" }),
    job({ status: "pending", dryRun: true }),
    job({ purpose: "replacement", status: "pending", dryRun: true }),
    job({ status: "pending", simulationMode: "unsupported" }),
    job({ status: "running", challengeId: pending.challengeId }),
  ]);
  const actual = await Job.distinct("challengeId", dispatchRecoveryFilter())
    .maxTimeMS(RECOVERY_QUERY_MAX_TIME_MS);
  assert.deepEqual(actual.map(String).sort(), expected.map(j => String(j.challengeId)).sort());
  const replacements = await Job.find(dispatchRecoveryFilter({ replacement: true }))
    .select("_id").lean().maxTimeMS(RECOVERY_QUERY_MAX_TIME_MS);
  assert.deepEqual(replacements.map(j => String(j._id)).sort(),
    [replacement, reservedReplacement].map(j => String(j._id)).sort());

  const explain = () => mongoose.connection.db.command({
    explain: {
      distinct: Job.collection.collectionName, key: "challengeId",
      query: dispatchRecoveryFilter(), maxTimeMS: RECOVERY_QUERY_MAX_TIME_MS,
    },
    verbosity: "executionStats",
  });
  assertBoundedPlan(await explain(), 12);
  assertBoundedPlan(await Job.find(dispatchRecoveryFilter({ replacement: true }))
    .select("_id").maxTimeMS(RECOVERY_QUERY_MAX_TIME_MS).explain("executionStats"), 12);

  // Completing work removes it from the partial index; idle recovery examines
  // no historical job documents, regardless of how much history is retained.
  await Job.collection.updateMany({}, { $set: { status: "completed", dispatchReserved: false } });
  assert.deepEqual(await Job.distinct("challengeId", dispatchRecoveryFilter()), []);
  assertBoundedPlan(await explain(), 0);
  // The rollout can be safely repeated without dropping or rebuilding indexes.
  assert.equal(await Job.collection.createIndex(dispatchRecoveryIndex.key, dispatchRecoveryIndex.options),
    dispatchRecoveryIndex.options.name);
});
