const test = require("node:test");
const assert = require("node:assert/strict");
const { summarize } = require("./results");
const { guardLesson } = require("./content");
const { complete } = require("./schedule");

test("semester summaries follow each custom definition and omit missing values", () => {
  const definitions = ["min", "max", "avg", "sum", "none", "last"].map(
    (aggregation) => ({
      key: aggregation,
      label: aggregation,
      aggregation,
      format: "currency",
      dataType: "number",
    }),
  );
  const numberFields = (value) =>
    Object.fromEntries(definitions.map((d) => [d.key, value]));
  const run = {
    rounds: ["earlier", "now"],
    challengeId: "now",
    definitions: [
      ...definitions,
      { key: "boolean", label: "Verified", dataType: "boolean" },
      { key: "comment", label: "Category", dataType: "string" },
      { key: "unused", label: "Not recorded", dataType: "number" },
    ],
  };
  const rows = [
    {
      challengeId: "earlier",
      userId: "A",
      metrics: { ...numberFields(8), boolean: true },
    },
    {
      challengeId: "now",
      userId: "A",
      metrics: {
        ...numberFields(0),
        boolean: false,
        comment: "Sensitive text",
      },
    },
    { challengeId: "now", userId: "B", metrics: {} },
    { challengeId: "later", userId: "A", metrics: numberFields(5000) },
  ];
  const summary = summarize(run, rows, []);
  assert.deepEqual(
    summary.map((m) => m.semester.value),
    [
      "$0.00",
      "$8.00",
      "$4.00",
      "$8.00",
      "$0.00",
      "$0.00",
      "0 yes, 1 no",
      "1 distinct responses",
    ],
  );
  assert.ok(summary.every((m) => m.current.n === 1));
  assert.doesNotMatch(JSON.stringify(summary), /Sensitive text/);
});

test("a metric can change labels without merging measurements that changed meaning", () => {
  const current = {
    key: "custom",
    label: "Loss",
    dataType: "number",
    format: "percent",
    aggregation: "avg",
    aiPromptRule: "loss rate",
  };
  const run = {
    rounds: ["first", "second", "third"],
    challengeId: "third",
    definitions: [current],
  };
  const snapshots = [
    {
      challengeId: "first",
      definitions: [
        { ...current, format: "currency", aiPromptRule: "loss dollars" },
      ],
    },
    { challengeId: "second", definitions: [{ ...current, label: "Waste" }] },
  ];
  const rows = run.rounds.map((challengeId, i) => ({
    challengeId,
    userId: "A",
    metrics: { custom: [59, 0.1, 0.2][i] },
  }));
  const [summary] = summarize(run, rows, snapshots);
  assert.equal(summary.shortened, true);
  assert.equal(summary.semester.value, "15.0%");
  assert.equal(summary.current.value, "20.0%");
});

test("a concept lesson rejects copied titles and scenario text", () => {
  const challenge = {
    title: "Snow day pizza",
    description:
      "The store has to choose between ordering raw materials or buying advertising",
  };
  for (const line of [
    challenge.title,
    challenge.description,
    "Class results fell this week",
    "Our leaderboard shows",
  ]) {
    assert.throws(() => guardLesson({ example: line }, challenge));
  }
  const content = { topic: "Tradeoffs" };
  assert.equal(guardLesson(content, challenge), content);
});

test("closing alone, initial balances, failed calculations and preliminary runs never qualify", () => {
  const ready = {
    week: 1,
    isClosed: true,
    isPublished: true,
    automationStatus: "processed",
    automatedProcessedAt: new Date(),
  };
  assert.equal(complete(ready), true);
  for (const change of [
    { week: 0 },
    { automationStatus: "processing" },
    { processingRun: { preparing: true } },
    { automationStatus: "FAILED" },
    { automatedProcessedAt: null },
    { isPublished: false },
  ]) {
    assert.equal(complete({ ...ready, ...change }), false);
  }
});
