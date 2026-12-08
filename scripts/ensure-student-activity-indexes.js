#!/usr/bin/env node
// Additive only. Never backfill activity or drop/rebuild existing indexes.
async function main() {
  if (!process.argv.includes("--apply")) {
    console.log(
      "Dry run: create StudentActivityEvent and StudentChallengeView indexes, and the challenge participation recovery index. Pass --apply to connect and apply.",
    );
    return;
  }
  require("../lib/load-local-env")();
  const mongoose = require("mongoose");
  try {
    const Event = require("../services/studentActivity/activityEvent.model");
    const View = require("../services/studentActivity/challengeView.model");
    const Challenge = require("../services/challenge/challenge.model");
    await require("../lib/mongo-connection").ensureMongoConnected();
    await Event.createIndexes();
    await View.createIndexes();
    await Challenge.collection.createIndex(
      { isClosed: 1, "participationRun.reconciledAt": 1 },
      {
        partialFilterExpression: { "participationRun.id": { $exists: true } },
      },
    );
    console.log(
      "Student activity indexes ready. No historical records were modified.",
    );
  } finally {
    await mongoose.disconnect();
    const { queues } = require("../lib/queues");
    await Promise.all(Object.values(queues).map((queue) => queue.close()));
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
