const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { JSDOM } = require("jsdom");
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
  fireEvent,
  screen,
  cleanup,
  waitFor,
  act,
} = require("@testing-library/react");
const calls = [];
let state;
const opened = {
  status: "open",
  revision: 0,
  closedAccess: "read_only",
  timezone: "America/Chicago",
  enrollmentDays: 14,
};
const load = Module._load;
const api = async (room, change) => {
  assert.equal(room, "workshop");
  if (!change) return state;
  calls.push(change);
  if (change.action === "schedule" && !change.confirm)
    throw {
      isAxiosError: true,
      response: {
        data: {
          code: "CLOSURE_CONFLICT",
          details: { items: ["Round two — opening"] },
        },
      },
    };
  state = {
    ...state,
    closedAccess: change.access || state.closedAccess,
    revision: state.revision + 1,
  };
  if (change.action === "schedule")
    Object.assign(state, {
      status: "scheduled",
      closesAt: "2099-01-04T06:00:00Z",
    });
  if (change.action === "close")
    Object.assign(state, {
      status: "closed",
      closesAt: "2026-01-01T20:00:00Z",
    });
  if (["cancel", "reopen"].includes(change.action))
    Object.assign(state, { status: "open", closesAt: null });
  return state;
};
Module._load = function (request, parent, main) {
  if (request === "@/context/AuthContext")
    return { useAuth: () => ({ refetchMe: async () => {} }) };
  if (request === "@/services/classroom") return { lifecycle: api };
  return load(request, parent, main);
};
const Closure =
  require("../../apps/web/src/components/ClassroomClosure.tsx").default;
const {
  ClassroomStatus,
  Allowance,
} = require("../../apps/web/src/components/ClassroomStatus.tsx");
Module._load = load;
test.afterEach(cleanup);
test.beforeEach(() => {
  state = { ...opened };
  calls.length = 0;
});
const click = async (name) => {
  const button = await screen.findByRole("button", { name });
  await act(async () => {
    fireEvent.click(button);
  });
};
test("scheduling with a date alone waits for conflict confirmation and supports cancellation", async () => {
  render(h(Closure, { id: "workshop" }));
  const date = await screen.findByLabelText("Closing date");
  fireEvent.change(date, { target: { value: "2099-01-03" } });
  fireEvent.click(screen.getByLabelText(/No access/));
  await click("Schedule closure");
  await screen.findByText("Round two — opening");
  assert.equal(state.status, "open");
  await click("Schedule anyway");
  await screen.findByText(/Closes Jan/);
  assert.equal(state.closedAccess, "none");
  assert.equal(calls[1].time, "");
  assert.equal(calls[1].confirm, true);
  await click("Cancel scheduled closure");
  await screen.findByText(/Open · No closing date/);
});
test("immediate closure, access change and reopen are distinct actions", async () => {
  render(h(Closure, { id: "workshop" }));
  await click("Close now");
  assert.equal(calls.length, 0);
  await click("Confirm closure");
  await screen.findByText(/Closed Jan/);
  fireEvent.click(screen.getByLabelText(/No access/));
  await click("Save access");
  await waitFor(() => assert.equal(state.closedAccess, "none"));
  assert.equal(state.status, "closed");
  await click("Reopen classroom");
  await screen.findByText(/Future events resume/);
  await act(async () => {
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Reopen classroom" })
        .find((b) => !b.matches(":disabled")),
    );
  });
  await screen.findByText(/Open · No closing date/);
  assert.deepEqual(
    calls.map((c) => c.action),
    ["close", "access", "reopen"],
  );
});
test("status describes the time and access, and an exhausted allowance offers a direct contact", () => {
  render(
    h(ClassroomStatus, {
      room: {
        isActive: true,
        lifecycle: {
          ...opened,
          status: "scheduled",
          closesAt: "2099-01-04T06:00:00Z",
        },
      },
    }),
  );
  assert.match(
    screen.getByText(/Read-only afterward/).textContent,
    /Closes Jan/,
  );
  render(
    h(Allowance, {
      capacity: {
        available: 0,
        used: 2,
        reserved: 0,
        limit: 2,
        allowed: false,
      },
    }),
  );
  assert.ok(screen.getByText("2 used"));
  assert.equal(screen.getByRole("link").href, "https://scalelxp.com/contact");
});
