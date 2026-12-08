const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const Module = require("node:module");
const path = require("node:path");
const dom = new JSDOM("<!doctype html><body></body>", {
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
require("esbuild-register/dist/node").register({ jsx: "automatic" });
const h = require("react").createElement;
const {
  render,
  screen,
  cleanup,
  fireEvent,
} = require("@testing-library/react");
const { MemoryRouter } = require("react-router-dom");
const root = path.resolve(__dirname, "../../apps/web/src");
const load = Module._load;
const challenges = [
  {
    _id: "a",
    week: 2,
    title: "Pricing",
    completionStatus: "NOT_COMPLETED",
    decision: { generation: { method: "DEFAULTS" } },
    ledgerEntry: { summary: "A released result" },
  },
  {
    _id: "b",
    week: 1,
    title: "Inventory",
    completionStatus: "COMPLETED",
    completedByStudent: true,
  },
  { _id: "c", week: 3, title: "Forecast", completionStatus: "OVERDUE" },
];
Module._load = function (request, parent, isMain) {
  const resolved = request.startsWith("@/")
    ? path.join(root, request.slice(2))
    : request.startsWith(".") && parent
      ? path.resolve(path.dirname(parent.filename), request)
      : request;
  if (resolved === path.join(root, "context/AuthContext"))
    return {
      useAuth: () => ({
        activeClassroom: { _id: "class", name: "Spring" },
        userRole: "org:member",
      }),
    };
  if (resolved === path.join(root, "services/challenge"))
    return {
      __esModule: true,
      default: { getAll: async () => ({ data: challenges }) },
    };
  if (resolved === path.join(root, "components/Layouts/BasicLayout"))
    return { __esModule: true, default: ({ children }) => children };
  if (
    [
      "components/LoadingOverlay",
      "components/Metrics/MetricsKpiRow",
      "services/base",
      "config",
    ].some((s) => resolved === path.join(root, s))
  )
    return { __esModule: true, default: () => null };
  return load.call(this, resolved, parent, isMain);
};
const {
  CompletionTable,
} = require("../../apps/web/src/pages/Teacher/Completion.tsx");
const StudentChallenges =
  require("../../apps/web/src/pages/Student/Challenges/Challenges.tsx").default;
Module._load = load;
test.afterEach(cleanup);
test.after(() => dom.window.close());

test("professor can identify every missed challenge, then narrow by name, challenge or student ID", () => {
  const report = {
    classroomId: "class",
    challenges: [
      {
        id: "a",
        title: "Pricing",
        dueAt: "2027-03-15T04:59:00Z",
        missed: 1,
        completed: 1,
      },
      {
        id: "b",
        title: "Inventory",
        dueAt: "2027-03-14T05:59:00Z",
        missed: 1,
        completed: 0,
      },
    ],
    students: [
      {
        id: "1",
        name: "Lee, Ana",
        studentNumber: "001",
        missed: 1,
        statuses: ["NOT_COMPLETED", "OVERDUE"],
      },
      {
        id: "2",
        name: "Cole, Mia",
        studentNumber: "002",
        missed: 1,
        statuses: ["COMPLETED", "NOT_COMPLETED"],
      },
      {
        id: "3",
        name: "Lin, Sam",
        studentNumber: "003",
        missed: 0,
        statuses: ["NOT_APPLICABLE", "PENDING"],
      },
    ],
  };
  render(
    h(
      MemoryRouter,
      { initialEntries: ["/completion"] },
      h(CompletionTable, { report }),
    ),
  );
  assert.equal(screen.getAllByText("Not applicable").length, 1);
  const first = () => screen.getAllByRole("columnheader")[1].textContent;
  assert.match(first(), /Due Mar 13, 2027Inventory/);
  fireEvent.change(screen.getByLabelText("Due date order"), {
    target: { value: "desc" },
  });
  assert.match(first(), /Due Mar 14, 2027Pricing/);
  const due = screen.getByLabelText("Due date");
  fireEvent.change(due, { target: { value: "2027-03-13" } });
  assert.ok(screen.getByRole("button", { name: "Not completed 1" }));
  assert.equal(screen.queryByRole("link", { name: /Pricing$/ }), null);
  assert.match(
    screen.getByText("Lee, Ana").closest("tr").textContent,
    /Overdue/,
  );
  fireEvent.change(due, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Not completed 2" }));
  assert.equal(screen.queryByText("Lin, Sam"), null);
  assert.ok(screen.getByRole("link", { name: /Pricing$/ }));
  assert.ok(screen.getByRole("link", { name: /Inventory$/ }));
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "Ana Lee" } });
  assert.equal(screen.queryByRole("link", { name: /Inventory$/ }), null);
  assert.ok(screen.getByRole("link", { name: "Lee, Ana" }));
  fireEvent.change(search, { target: { value: "002" } });
  assert.ok(screen.getByRole("link", { name: "Cole, Mia" }));
  fireEvent.change(search, { target: { value: "" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Challenge" }), {
    target: { value: "a" },
  });
  assert.equal(screen.queryByText("Cole, Mia"), null);
  assert.ok(screen.getByRole("link", { name: "Lee, Ana" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  assert.ok(screen.getByText("Lin, Sam"));
});

test("student dashboard link opens missed challenges only, even with released results", async () => {
  render(
    h(
      MemoryRouter,
      { initialEntries: ["/challenges?status=missed"] },
      h(StudentChallenges),
    ),
  );
  await screen.findByText("Pricing");
  assert.ok(screen.getByText(/SCALE used default decisions/));
  assert.equal(screen.queryByText("Inventory"), null);
  assert.equal(screen.queryByText("Forecast"), null);
  fireEvent.click(screen.getByRole("button", { name: "Still open 1" }));
  assert.ok(screen.getByText("Forecast"));
  assert.ok(screen.getByRole("button", { name: "Complete challenge" }));
  fireEvent.click(screen.getByRole("button", { name: "Completed 1" }));
  assert.ok(screen.getByText("Inventory"));
  assert.equal(screen.queryByText("Pricing"), null);
});
