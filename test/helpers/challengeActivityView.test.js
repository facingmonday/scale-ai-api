const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://example.test",
});
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "MutationObserver",
  "getComputedStyle",
])
  global[key] = dom.window[key];
Object.defineProperty(global, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require("react");
const { MemoryRouter } = require("react-router-dom");
const {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
  act,
} = require("@testing-library/react");
require("esbuild-register/dist/node").register({ jsx: "automatic" });
const h = React.createElement;
const root = path.resolve(__dirname, "../../apps/web/src");
const load = Module._load;
let reportImpl, profileImpl, activityImpl, detailImpl;
const labels = {
  MANUAL: "Manual",
  DEFAULTS: "Defaults used",
  FORWARDED_PREVIOUS: "Forwarded",
  AI: "AI generated",
  AI_FALLBACK: "AI fallback",
  SKIPPED: "Skipped",
  PENDING: "Awaiting submission",
  MISSING: "No decision recorded",
  UNKNOWN: "Method not recorded",
  NOT_APPLICABLE: "Not applicable",
};
Module._load = function (request, parent, isMain) {
  const name =
    request.startsWith(".") && parent
      ? path
          .resolve(path.dirname(parent.filename), request)
          .replace(/\.(tsx?|jsx?)$/, "")
      : request;
  if (name === path.join(root, "services/challengeActivity"))
    return {
      PARTICIPATION_LABELS: labels,
      getChallengeActivity: (...args) => reportImpl(...args),
      getChallengeActivityDetail: (...args) => detailImpl(...args),
    };
  if (name === path.join(root, "services/studentActivity"))
    return { getStudentActivity: (...args) => activityImpl(...args) };
  if (name === path.join(root, "services/profile"))
    return {
      __esModule: true,
      default: { getStudentStoreAdmin: (...args) => profileImpl(...args) },
    };
  if (name === path.join(root, "components/LoadingOverlay"))
    return { __esModule: true, default: () => null };
  return load.call(this, request, parent, isMain);
};
const {
  ChallengeActivityTable,
  default: Overview,
} = require("../../apps/web/src/components/StudentChallengeOverview.tsx");
const Activity =
  require("../../apps/web/src/components/StudentActivity.tsx").default;
const {
  currentLedgerMetrics,
} = require("../../apps/web/src/utils/challengeActivity.ts");
const report = {
  classroomId: "class",
  studentId: "student",
  classroomName: "Supply Chain Management",
  timezone: "America/Chicago",
  rows: [
    {
      challengeId: "one",
      title: "The Dough Must Go On",
      status: "MANUAL",
      label: "Manual",
      lifecycle: "Closed",
      processingStatus: "completed",
      summary: [
        { label: "Flour", value: 0 },
        { label: "Promote", value: false },
      ],
      answerCount: 3,
      openedAt: "2026-10-12T14:00:00Z",
      closedAt: "2026-10-13T22:00:00Z",
      firstViewedAt: "2026-10-12T14:14:00Z",
      studentSubmittedAt: "2026-10-12T14:26:00Z",
      completionStatus: "COMPLETED",
    },
    {
      challengeId: "two",
      title: "Halloweek Movie Night",
      status: "DEFAULTS",
      completionStatus: "NOT_COMPLETED",
      label: "Defaults used",
      lifecycle: "Closed",
      summary: [],
      answerCount: 0,
    },
    {
      challengeId: "three",
      title: "Homecoming Pop-Up",
      status: "SKIPPED",
      completionStatus: "NOT_COMPLETED",
      label: "Skipped",
      inferred: true,
      lifecycle: "Closed",
      summary: [],
      answerCount: 0,
    },
  ],
  summary: {
    total: 3,
    counts: Object.fromEntries(
      Object.keys(labels).map((key) => [
        key,
        ["MANUAL", "DEFAULTS", "SKIPPED"].includes(key) ? 1 : 0,
      ]),
    ),
    inferredSkipped: 1,
  },
  metricDefinitions: [
    {
      key: "revenue",
      label: "Revenue",
      dataType: "number",
      format: "currency",
      aggregation: "sum",
      displayIn: { kpi: true },
    },
    {
      key: "cash",
      label: "Cash balance",
      dataType: "number",
      format: "currency",
      aggregation: "last",
      displayIn: { kpi: true },
    },
    {
      key: "inventory",
      label: "Inventory",
      dataType: "number",
      format: "units",
      aggregation: "none",
      displayIn: { kpi: true },
    },
  ],
  ledger: {
    entries: [
      { id: "new", metrics: { revenue: 20, cash: 120 } },
      { id: "old", metrics: { revenue: 10, cash: 100 } },
    ],
    initial: { metrics: { revenue: 500, cash: 90, inventory: 0 } },
    unreleasedCount: 1,
    updatedAt: "2026-10-13T22:01:00Z",
  },
};
const detail = {
  ...report.rows[0],
  decisionId: "decision",
  ledgerId: "ledger",
  description: "Balance flour inventory against an upcoming demand spike.",
  resultNarrative: "Your inventory covered the demand.",
  defaultsSource: "captured",
  recordedSubmissionCount: 1,
  answers: [
    {
      key: "flour",
      scope: "decision",
      label: "Flour",
      value: 0,
      defaultValue: 8,
    },
  ],
  timeline: [
    {
      id: "event",
      action: "submit",
      title: "Manual submission saved",
      at: "2026-10-12T14:26:00Z",
      source: "student",
    },
  ],
};
const profile = {
  shopName: "Pizza Time",
  storeDescription: "Three friends serving a slice of home.",
};
const mount = (component) => render(h(MemoryRouter, null, component));
test.beforeEach(() => {
  reportImpl = async () => structuredClone(report);
  detailImpl = async () => structuredClone(detail);
  profileImpl = async () => ({ data: profile });
  activityImpl = async () => ({
    data: [],
    hasMore: false,
    offset: 0,
    limit: 10,
  });
});
test.afterEach(cleanup);
test.after(() => {
  Module._load = load;
  dom.window.close();
});

test("current ledger sums configured totals, keeps sequence balances, and never repeats the initial ledger", () => {
  assert.deepEqual(currentLedgerMetrics(report), {
    revenue: 30,
    cash: 120,
    inventory: 0,
  });
  assert.deepEqual(
    currentLedgerMetrics({
      ...report,
      ledger: { ...report.ledger, entries: [] },
    }),
    report.ledger.initial.metrics,
  );
  assert.deepEqual(
    currentLedgerMetrics({
      ...report,
      ledger: { ...report.ledger, entries: [], initial: null },
    }),
    {},
  );
});
test("rows start collapsed, preserve skips and zero/false values, and expand only on demand", async () => {
  let calls = 0;
  mount(
    h(ChallengeActivityTable, {
      report,
      loadDetail: async () => {
        calls += 1;
        return detail;
      },
    }),
  );
  assert.ok(screen.getByText("Skipped · inferred"));
  assert.ok(screen.getByText("Flour: 0"));
  assert.ok(screen.getByText("Promote: No"));
  assert.equal(screen.queryByText(detail.description), null);
  assert.equal(calls, 0);
  const row = screen.getByRole("button", { name: /The Dough Must Go On/ });
  assert.equal(row.getAttribute("aria-expanded"), "false");
  fireEvent.click(row);
  await screen.findByText(detail.description);
  assert.equal(calls, 1);
  assert.equal(row.getAttribute("aria-expanded"), "true");
  assert.equal(
    screen
      .getByRole("link", { name: "View full decision" })
      .getAttribute("href"),
    "/decisions/decision",
  );
  assert.equal(
    screen.getByRole("link", { name: "View result" }).getAttribute("href"),
    "/challenges/one/ledger-entries/ledger",
  );
  fireEvent.click(row);
  fireEvent.click(row);
  assert.equal(calls, 1, "Reopening uses cached details");
});
test("the professor can display all missed challenges regardless of decision source", () => {
  mount(h(ChallengeActivityTable, { report, loadDetail: detailImpl }));
  fireEvent.click(screen.getByRole("button", { name: "Not completed 2" }));
  assert.ok(screen.getByRole("button", { name: /Homecoming Pop-Up/ }));
  assert.ok(screen.getByRole("button", { name: /Halloweek Movie Night/ }));
  assert.equal(screen.queryByRole("button", { name: /The Dough Must Go On/ }), null);
});
test("search and filters retain skipped rows and show matching counts", () => {
  mount(h(ChallengeActivityTable, { report, loadDetail: detailImpl }));
  fireEvent.click(screen.getByRole("button", { name: "Skipped 1" }));
  assert.ok(screen.getByRole("button", { name: /Homecoming Pop-Up/ }));
  assert.equal(
    screen.queryByRole("button", { name: /The Dough Must Go On/ }),
    null,
  );
  assert.ok(
    screen.getByText(
      "Showing 1 of 3 published challenges · Skipped challenges included",
    ),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Search challenges" }), {
    target: { value: "no match" },
  });
  assert.ok(screen.getByText("No challenges match these filters."));
});
test("changing classrooms aborts pending summaries/details and stale responses never appear", async () => {
  const calls = [];
  reportImpl = (classroomId, studentId, signal) =>
    new Promise((resolve) =>
      calls.push({ classroomId, studentId, signal, resolve }),
    );
  const view = mount(
    h(Overview, { classroomId: "first", studentId: "student" }),
  );
  await waitFor(() => assert.equal(calls.length, 1));
  view.rerender(
    h(
      MemoryRouter,
      null,
      h(Overview, { classroomId: "second", studentId: "student" }),
    ),
  );
  await waitFor(() => assert.equal(calls.length, 2));
  assert.equal(calls[0].signal.aborted, true);
  await act(async () =>
    calls[0].resolve({
      ...report,
      rows: [{ ...report.rows[0], title: "Stale class" }],
    }),
  );
  assert.equal(screen.queryByText("Stale class"), null);
  await act(async () => calls[1].resolve(report));
  let detailSignal;
  detailImpl = (_class, _student, _id, signal) => {
    detailSignal = signal;
    return new Promise(() => {});
  };
  fireEvent.click(screen.getByRole("button", { name: /The Dough Must Go On/ }));
  view.rerender(
    h(
      MemoryRouter,
      null,
      h(Overview, { classroomId: "third", studentId: "student" }),
    ),
  );
  assert.equal(detailSignal.aborted, true);
});
test("activity appends older events in place and a report failure leaves the profile and log usable", async () => {
  const pages = [
    {
      data: [
        {
          id: "new",
          title: "New event",
          at: "2026-10-13T22:00:00Z",
          challengeTitle: "Inventory",
        },
      ],
      hasMore: true,
    },
    {
      data: [
        {
          id: "old",
          title: "Older event",
          at: "2026-10-12T22:00:00Z",
          challengeTitle: "Inventory",
        },
      ],
      hasMore: false,
    },
  ];
  activityImpl = async (_class, _student, offset) => pages[offset / 10];
  const view = mount(
    h(Activity, { classroomId: "class", studentId: "student" }),
  );
  await screen.findByText("New event");
  fireEvent.click(screen.getByRole("button", { name: "Load older activity" }));
  await screen.findByText("Older event");
  assert.ok(screen.getByText("New event"));
  view.unmount();
  reportImpl = async () => {
    throw Error("Failed");
  };
  mount(h(Overview, { classroomId: "class", studentId: "student" }));
  await screen.findByText("Pizza Time");
  await screen.findByText(
    "Challenge activity and current ledger could not be loaded.",
  );
  assert.ok(screen.getByRole("heading", { name: "Activity log" }));
});
test("student completion appears before the ledger and activity log", async () => {
  mount(h(Overview, { classroomId: "class", studentId: "student" }));
  await screen.findByText("Pizza Time");
  await screen.findByText("Includes 1 unreleased result");
  const headings = screen
    .getAllByRole("heading")
    .map((element) => element.textContent);
  assert.ok(
    headings.findIndex((text) => text.startsWith("Challenge activity")) <
      headings.indexOf("Current ledger"),
  );
  assert.ok(
    headings.findIndex((text) => text.startsWith("Challenge activity")) <
      headings.indexOf("Activity log"),
  );
  assert.equal(screen.queryByText("Latest Results"), null);
  assert.ok(screen.getByText("$30.00"));
  assert.ok(screen.getByText("$120.00"));
  if (process.env.SCALE_ACTIVITY_PREVIEW_DIR) {
    fireEvent.click(
      screen.getByRole("button", { name: /The Dough Must Go On/ }),
    );
    await screen.findByText(detail.description);
    const fs = require("node:fs");
    fs.mkdirSync(process.env.SCALE_ACTIVITY_PREVIEW_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(process.env.SCALE_ACTIVITY_PREVIEW_DIR, "fixture.json"),
      JSON.stringify({ report, detail, profile, labels }),
    );
    fs.writeFileSync(
      path.join(process.env.SCALE_ACTIVITY_PREVIEW_DIR, "index.html"),
      `<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="style.css"></head><body><main class="container p-6"><p class="text-xs text-text-muted mb-4">Student detail · Local verification fixture</p>${document.body.innerHTML}</main></body></html>`,
    );
  }
});
