const { createHash } = require("node:crypto");
const Challenge = require("../challenge/challenge.model");
const Decision = require("../decision/decision.model");
const Ledger = require("../ledger/ledger.model");
const Metric = require("../metricDefinition/metricDefinition.model");
const Run = require("./run.model");
const { evidence } = require("../decision/completion");

function scope({ organization, classroomId }) {
  return { organization, classroomId };
}
function identity(run) {
  return { ...scope(run), challengeId: run.challengeId };
}
function digest(data) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

async function definitions(room) {
  return Metric.find({ ...scope(room), isActive: true })
    .select(
      "key label description aiPromptRule dataType format sortOrder aggregation displayIn leaderboardSortDirection isActive",
    )
    .sort({ sortOrder: 1, label: 1 })
    .lean();
}

function sameMeaning(a, b) {
  return (
    a &&
    b &&
    a.dataType === b.dataType &&
    a.format === b.format &&
    (a.aiPromptRule || a.description || "") ===
      (b.aiPromptRule || b.description || "")
  );
}

function format(value, def) {
  if (def.format === "currency")
    return value.toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
    });
  if (def.format === "percent")
    return (Math.abs(value) <= 1 ? value * 100 : value).toFixed(1) + "%";
  return value.toLocaleString("en-US", {
    maximumFractionDigits: ["count", "units"].includes(def.format) ? 0 : 2,
  });
}

function aggregate(values, definition) {
  if (definition.dataType !== "number") return values.at(-1);
  switch (definition.aggregation) {
    case "sum":
      return values.reduce((a, b) => a + b, 0);
    case "avg":
      return values.reduce((a, b) => a + b, 0) / values.length;
    case "min":
      return Math.min(...values);
    case "max":
      return Math.max(...values);
    default:
      return values.at(-1);
  }
}

function summary(values, def) {
  if (!values.length) return null;
  const n = values.length;
  // Free text can identify a student. Report the distribution without disclosing it.
  if (def.dataType === "string")
    return { value: new Set(values).size + " distinct responses", n };
  if (def.dataType === "boolean")
    return {
      value:
        values.filter(Boolean).length +
        " yes, " +
        values.filter((v) => !v).length +
        " no",
      n,
    };
  return {
    value: format(values.reduce((a, b) => a + b, 0) / n, def),
    n,
    range:
      format(Math.min(...values), def) +
      " to " +
      format(Math.max(...values), def),
  };
}

function summarize(run, entries, snapshots) {
  const history = new Map(
    snapshots.map((s) => [String(s.challengeId), s.definitions]),
  );
  const byRound = new Map(run.rounds.map((id) => [String(id), []]));
  for (const entry of entries)
    byRound.get(String(entry.challengeId))?.push(entry);
  const metrics = [];
  for (const def of run.definitions) {
    const perShop = new Map();
    const trend = [];
    let shortened = false;
    for (const [id, rows] of byRound) {
      const prior = history.get(id);
      if (
        id !== String(run.challengeId) &&
        prior &&
        !sameMeaning(
          def,
          prior.find((d) => d.key === def.key),
        )
      ) {
        shortened = true;
        continue;
      }
      const values = [];
      for (const row of rows) {
        const value =
          row.metrics instanceof Map
            ? row.metrics.get(def.key)
            : row.metrics?.[def.key];
        if (
          typeof value !== def.dataType ||
          value === "" ||
          (def.dataType === "number" && !Number.isFinite(value))
        )
          continue;
        const user = String(row.userId);
        if (!perShop.has(user)) perShop.set(user, []);
        perShop.get(user).push(value);
        values.push(value);
      }
      trend.push(summary(values, def));
    }
    if (!perShop.size) continue;
    const semester = summary(
      Array.from(perShop.values(), (values) => aggregate(values, def)),
      def,
    );
    const rule =
      def.dataType === "number" && def.aggregation !== "none"
        ? def.aggregation
        : "last";
    metrics.push({
      label: def.label,
      highlight: def.displayIn?.kpi === true,
      rule: rule || "last",
      current: trend.at(-1),
      semester,
      shortened,
      trend: trend.slice(-3).map((s) => s?.value ?? "No data"),
      previous: trend.at(-2) || null,
    });
  }
  return metrics;
}

async function results(run) {
  const query = { ...scope(run), challengeId: { $in: run.rounds } };
  const [entries, snapshots, decisions] = await Promise.all([
    Ledger.find(query).select("userId challengeId metrics").lean(),
    Run.find(query).select("challengeId definitions").lean(),
    Decision.find(identity(run))
      .select(
        "generation.method studentSubmittedAt studentLastSubmittedAt submissionEvidence",
      )
      .lean(),
  ]);
  const count = entries.filter(
    (e) => String(e.challengeId) === String(run.challengeId),
  ).length;
  const automated = decisions.filter((d) => evidence(d) === "AUTOMATED").length;
  return {
    count,
    automated,
    rounds: run.rounds.length,
    metrics: summarize(run, entries, snapshots),
  };
}

async function standings(run) {
  const Classroom = require("../classroom/classroom.model");
  const [releasedIds, active] = await Promise.all([
    Challenge.distinct("_id", {
      ...scope(run),
      isPublished: true,
      isClosed: true,
      $or: [{ isFeedbackReleased: true }, { feedbackReleaseMode: "IMMEDIATE" }],
    }),
    definitions(run),
  ]);
  const ids = new Set(releasedIds.map(String));
  if (
    ids.size !== run.rounds.length ||
    !run.rounds.every((id) => ids.has(String(id)))
  )
    return [];
  const categories = [];
  for (const { definition, direction } of Metric.selectLeaderboardDefinitions(
    active,
    "student",
  )) {
    const saved = run.definitions.find((d) => d.key === definition.key);
    if (
      !sameMeaning(saved, definition) ||
      saved.aggregation !== definition.aggregation
    )
      continue;
    const board = await Classroom.buildLeaderboardCategory({
      classroomId: run.classroomId,
      organizationId: run.organization,
      definition,
      direction,
      student: { releasedIds, memberId: null },
    });
    const rows = board.entries
      .filter((entry) => entry.profileName)
      .map((entry) => ({
        rank: entry.rank,
        shop: entry.profileName,
        score: format(entry.metricTotal, definition),
      }));
    if (rows.length)
      categories.push({ label: definition.label, direction, rows });
  }
  return categories;
}

async function downloadKey(file) {
  if (!file.outdated) {
    try {
      const run = await Run.findOne(identity(file)).lean();
      if (run && digest(await standings(run)) === file.standingsHash)
        return file.key;
    } catch (error) {
      console.warn("Serving presentation without standings", error.name);
    }
  }
  return file.anonymousKey;
}

module.exports = {
  definitions,
  results,
  summarize,
  standings,
  downloadKey,
  digest,
  scope,
  identity,
};
