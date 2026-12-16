#!/usr/bin/env node
// Additive only: never drop indexes, rewrite jobs, or start application workers.
const { parseArgs } = require("node:util");
const {
  dispatchRecoveryIndex,
  dispatchRecoveryFilter,
  RECOVERY_QUERY_MAX_TIME_MS,
} = require("../services/job/lib/recoveryQueries");

function summarizePlan(plan) {
  if (!plan || typeof plan !== "object") return [];
  return [
    ...(plan.stage ? [{ stage: plan.stage, index: plan.indexName }] : []),
    ...Object.values(plan).flatMap(summarizePlan),
  ];
}

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      database: { type: "string" },
    },
  });
  if (values.apply && values.check) throw new Error("Choose --apply or --check.");
  if (!values.apply && !values.check) {
    console.log(JSON.stringify({
      mode: "dry-run", collection: "simulationjobs", ...dispatchRecoveryIndex,
      instructions: "Set ENV_FILE or injected MONGO_* variables. Pass --database <name> --check for read-only verification, or --database <name> --apply to create and verify the index.",
    }, null, 2));
    return;
  }
  // Local production credentials may default to the legacy 'scale' database.
  // Require the intended namespace explicitly instead of silently using it.
  if (!values.database) throw new Error("--database is required for --apply and --check.");
  require("../lib/load-local-env")();
  const { MongoClient } = require("mongodb");
  const { getMongoUrl } = require("../lib/mongo-connection");
  const client = new MongoClient(getMongoUrl(), {
    maxPoolSize: 1, serverSelectionTimeoutMS: 10_000, connectTimeoutMS: 10_000,
  });
  try {
    await client.connect();
    const db = client.db(values.database);
    const collection = db.collection("simulationjobs");
    if (values.apply) {
      await collection.createIndex(dispatchRecoveryIndex.key, dispatchRecoveryIndex.options);
    }
    const indexes = await collection.listIndexes().toArray();
    const indexPresent = indexes.some(index => index.name === dispatchRecoveryIndex.options.name);
    const plans = [];
    for (const replacement of [true, false]) {
      const command = replacement
        ? { find: "simulationjobs", filter: dispatchRecoveryFilter({ replacement }), projection: { _id: 1 } }
        : { distinct: "simulationjobs", key: "challengeId", query: dispatchRecoveryFilter() };
      const explain = await db.command({
        explain: { ...command, maxTimeMS: RECOVERY_QUERY_MAX_TIME_MS },
        verbosity: "queryPlanner",
      });
      plans.push({
        query: replacement ? "replacementRecovery" : "simulationRecovery",
        plan: summarizePlan(explain.queryPlanner.winningPlan),
      });
    }
    console.log(JSON.stringify({ database: values.database, indexPresent, plans }, null, 2));
    if (!indexPresent || plans.some(({ plan }) => plan.some(({ stage }) => stage === "COLLSCAN"))) {
      throw new Error("Recovery index verification failed; inspect the reported query plans.");
    }
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
