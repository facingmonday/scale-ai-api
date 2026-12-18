const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<!doctype html><body></body>");
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "Node",
  "MutationObserver",
]) {
  global[key] = dom.window[key];
}
require("esbuild-register/dist/node").register({
  jsx: "automatic",
  define: { "import.meta.env": "{}" },
});
const h = require("react").createElement;
const { useForm, FormProvider } = require("react-hook-form");
const {
  render,
  screen,
  fireEvent,
  cleanup,
} = require("@testing-library/react");
const Form =
  require("../../apps/web/src/components/Metrics/MetricDefinitionsForm.tsx").default;
const Board =
  require("../../apps/web/src/components/dashboard/LeaderboardSnapshot.tsx").default;
test.afterEach(cleanup);

test("new metric posts the classroom and student opt-in together", async (t) => {
  const service = require("../../apps/web/src/services/metricDefinition.tsx").default;
  const auth = require("../../apps/web/src/services/base.tsx").default;
  t.mock.method(auth, "getHeaders", async () => ({}));
  const post = t.mock.method(require("axios"), "post", async () => ({ data: {} }));
  const metric = {
    label: "Speed", key: "speed", dataType: "number",
    displayIn: { leaderboard: false, studentLeaderboard: true },
  };
  await service.create("sample-class", metric);
  assert.deepEqual(post.mock.calls[0].arguments[1], {
    ...metric, classroomId: "sample-class",
  });
});

test("metric editor separates audiences, weekly rank and shared calculation", () => {
  function Editor() {
    const form = useForm({
      defaultValues: {
        label: "Waste",
        dataType: "number",
        aggregation: "sum",
        isActive: true,
        leaderboardSortDirection: "desc",
        displayIn: { leaderboard: true },
      },
    });
    return h(FormProvider, form, h(Form));
  }
  render(h(Editor));
  const teacher = screen.getByLabelText("Show on teacher leaderboard");
  const student = screen.getByLabelText("Show on student leaderboard");
  const primary = screen.getByLabelText(/Primary metric/);
  assert.equal(student.checked, false);
  fireEvent.click(teacher);
  assert.equal(teacher.checked, false);
  assert.equal(primary.disabled, false);
  fireEvent.click(student);
  assert.equal(student.checked, true);
  assert.equal(teacher.checked, false);
  fireEvent.change(screen.getByLabelText(/Calculation/), {
    target: { value: "avg" },
  });
  fireEvent.change(screen.getByLabelText("Ranking"), {
    target: { value: "asc" },
  });
  screen.getByText(
    /average of Waste across challenges with a recorded value. Lowest value wins/
  );
  fireEvent.click(screen.getByLabelText("Active"));
  assert.ok(teacher.disabled && student.disabled && primary.disabled);
  fireEvent.click(screen.getByLabelText("Active"));
  fireEvent.change(screen.getByLabelText(/Data type/), {
    target: { value: "string" },
  });
  assert.ok(teacher.disabled && student.disabled && primary.disabled);
});

test("student boards show five stores, ties and the viewer exactly once", () => {
  const category = {
    metric: {
      key: "costs",
      label: "Costs",
      format: "currency",
      aggregation: "none",
    },
    direction: "asc",
    entries: Array.from({ length: 5 }, (_, i) => ({
      profileName: "Store " + i,
      rank: i + 1,
      metricTotal: i,
      isTied: i === 4,
      isSelf: false,
    })),
    ownEntry: {
      profileName: "Mine",
      rank: 5,
      isTied: true,
      metricTotal: 4,
      isSelf: true,
    },
  };
  const board = (leaderboards) =>
    h(Board, { variant: "student", dashboard: { leaderboards } });
  const { rerender, container } = render(board([]));
  assert.equal(container.textContent, "");
  rerender(board([category]));
  screen.getByText("Latest value · Lowest value wins");
  assert.equal(screen.getAllByRole("listitem").length, 6);
  assert.equal(screen.getAllByText("T-5.").length, 2);
  assert.match(
    screen.getByText("(You)").closest("li").textContent,
    /Mine.*\$4\.00/
  );
  category.entries[1].isSelf = true;
  rerender(board([{ ...category, ownEntry: null }]));
  assert.equal(screen.getAllByRole("listitem").length, 5);
  assert.match(screen.getByText("(You)").closest("li").textContent, /Store 1/);
  rerender(board([{ ...category, entries: [], ownEntry: null }]));
  screen.getByText("No released scores yet.");
});
