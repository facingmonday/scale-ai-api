const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");
const { fail } = require("../platform/staff");

const tools = ["lesson", "debrief", "guide"];
const keys = ["master", ...tools];
const levels = ["platform", "organization", "classroomAdmin", "classroom"];
// The platform scope has no owning school. A classroom's administrator
// restrictions and its shared teacher preferences are independent.
const schema = new mongoose.Schema({
  workspace: { type: String, required: true },
  level: { type: String, enum: levels, required: true },
  classroomId: { type: mongoose.Schema.Types.ObjectId, default: null },
  ...Object.fromEntries(
    keys.map((key) => [key, { type: Boolean, default: true }]),
  ),
  changedAt: Object.fromEntries(keys.map((key) => [key, Date])),
}).add(baseSchema);
schema.path("organization").required(function () {
  return this.level !== "platform";
});
schema.index(
  { workspace: 1, level: 1, organization: 1, classroomId: 1 },
  { unique: true },
);
const Settings =
  mongoose.models.TeachingSettings ||
  mongoose.model("TeachingSettings", schema);

function scopes({ organization, classroomId }) {
  const workspace = process.env.SCALE_WORKSPACE_ID || "local";
  return levels
    .slice(0, classroomId ? 4 : organization ? 2 : 1)
    .map((level) => ({
      workspace,
      level,
      organization: level === "platform" ? null : organization,
      classroomId: level.startsWith("classroom") ? classroomId : null,
    }));
}

async function read(scope, target = scopes(scope).at(-1).level) {
  const query = scopes(scope);
  const records = await Settings.find({ $or: query }).lean();
  const ordered = query.map(
    ({ level }) => records.find((r) => r.level === level) || { level },
  );
  const local = ordered.find((row) => row.level === target);
  const state = { values: {}, blocked: {}, effective: {}, changedAt: {} };
  for (const key of keys) {
    state.values[key] = local[key] !== false;
    const deny = ordered.find(
      (row) => row.master === false || row[key] === false,
    );
    state.blocked[key] = deny?.level || null;
    state.effective[key] = !deny;
    state.changedAt[key] = Math.max(
      ...ordered.flatMap((row) => [
        Number(row.changedAt?.master || 0),
        Number(row.changedAt?.[key] || 0),
      ]),
    );
  }
  return state;
}

async function save(scope, level, values, actor) {
  const query = scopes(scope).find((item) => item.level === level);
  if (
    !query ||
    !values ||
    !Object.keys(values).length ||
    Object.entries(values).some(
      ([key, value]) => !keys.includes(key) || typeof value !== "boolean",
    )
  ) {
    throw fail("Choose a teaching tool and an on or off setting.");
  }
  const fields = { ...values, updatedBy: actor };
  for (const key of keys) {
    if (Object.hasOwn(values, key)) fields["changedAt." + key] = new Date();
  }
  await Settings.updateOne(
    query,
    {
      $set: fields,
      $setOnInsert: { createdBy: actor },
    },
    { upsert: true, runValidators: true },
  );
  return read(scope, level);
}

function allowed(state, tool, requestedAt) {
  return (
    state.effective[tool] && state.changedAt[tool] < +new Date(requestedAt)
  );
}

module.exports = { tools, read, save, allowed };
