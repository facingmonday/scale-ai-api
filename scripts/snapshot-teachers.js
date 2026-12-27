// Freeze only currently approved, live Clerk school memberships. No Clerk writes.
const { parseArgs } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const { createClerkClient } = require("@clerk/backend");
const { snapshot } = require("../services/platform/teacherMigration");

async function main() {
  const {
    values: { environment, stage },
  } = parseArgs({
    options: { environment: { type: "string" }, stage: { type: "boolean" } },
  });
  if (!["dev", "prod"].includes(environment))
    throw Error("Specify --environment dev or prod.");
  const { getEnvironmentConfig } = await import("../.do/app-spec.mjs");
  const config = getEnvironmentConfig(environment);
  const file = path.resolve(__dirname, "..", config.envFile);
  const raw = fs.readFileSync(file, "utf8");
  const env = require("dotenv").parse(raw);
  if (
    !env.CLERK_SECRET_KEY?.startsWith(
      environment === "dev" ? "sk_test_" : "sk_live_",
    )
  )
    throw Error("Unexpected Clerk environment.");
  const client = createClerkClient({ secretKey: env.CLERK_SECRET_KEY });
  const plan = await snapshot(
    client.organizations,
    env.SCALE_WORKSPACE_ID || "spring-2027",
    env.SCALE_DATABASE || config.mongoDatabase,
  );
  const links = plan.schools.flatMap((s) => s.members);
  console.log(environment, {
    schools: plan.schools.length,
    teachers: new Set(links.map((m) => m.userId)).size,
    affiliations: links.length,
  });
  if (!links.length) throw Error("No approved teachers found.");
  const key = "SCALE_TEACHER_MIGRATION";
  const value = JSON.stringify(plan);
  if (env[key] === value) return console.log("Staged snapshot matches.");
  if (!stage) return console.log("Read-only preview. No settings changed.");
  if (env[key] || /^SCALE_TEACHER_MIGRATION=/m.test(raw))
    throw Error(
      "Review and remove the previous snapshot before staging a replacement.",
    );
  fs.appendFileSync(file, "\n" + key + "='" + value + "'\n");
  console.log("Staged in the ignored deployment file. No Clerk changes.");
}
main().catch((err) => {
  console.error(err.status || err.code || err.message);
  process.exitCode = 1;
});
