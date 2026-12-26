#!/usr/bin/env node
// Inventory by default. Only touch stored Vault objects belonging to each
// record's organization, never unrelated assets or externally hosted exports.
async function main() {
  require("../lib/load-local-env")();
  const mongoose = require("mongoose");
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);
  const File = require("../services/files/files.model");
  const { secureVaultFile } = require("../lib/spaces");
  const apply = process.argv.includes("--apply");
  const seen = new Set();
  const counts = {
    checked: 0,
    public: 0,
    externalReports: 0,
    needsReview: 0,
    failed: 0,
  };
  try {
    await require("../lib/mongo-connection").ensureMongoConnected();
    for await (const file of File.find({})
      .select("organization bucket key url fileUrl payload.gamma")
      .lean()
      .cursor()) {
      const bucket = file.bucket || process.env.SPACES_BUCKET;
      if (file.payload?.gamma?.exportUrl || file.payload?.gamma?.gammaUrl) {
        counts.externalReports++;
        console.warn("Review external export", String(file._id));
      }
      if (!file.key && !file.fileUrl && !file.url) continue;
      if (
        !bucket ||
        bucket !== process.env.SPACES_BUCKET ||
        !file.key?.startsWith("organizations/" + file.organization + "/vault/")
      ) {
        counts.needsReview++;
        console.warn("Review legacy storage reference", String(file._id));
        continue;
      }
      if (seen.has(file.key)) continue;
      seen.add(file.key);
      try {
        if (!(await secureVaultFile(bucket, file.key, apply))) counts.public++;
        counts.checked++;
      } catch (err) {
        counts.failed++;
        console.warn("Storage check failed", String(file._id), err.code);
      }
    }
    console.log(apply ? "Updated and checked" : "Read-only inventory", counts);
    if (
      counts.public ||
      counts.failed ||
      counts.needsReview ||
      counts.externalReports
    )
      process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}
main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
