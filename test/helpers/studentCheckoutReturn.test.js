const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { JSDOM } = require("jsdom");
const { window } = new JSDOM("<!doctype html><body></body>", {
  url: "https://example.test/",
});
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "navigator",
]) {
  Object.defineProperty(global, key, {
    value: window[key],
    configurable: true,
  });
}
global.IS_REACT_ACT_ENVIRONMENT = true;
require("esbuild-register/dist/node").register({ jsx: "automatic" });
const h = require("react").createElement;
const { BrowserRouter, Routes, Route } = require("react-router-dom");
const {
  render,
  screen,
  cleanup,
  waitFor,
  act,
} = require("@testing-library/react");

const calls = [];
const clerk = {
  user: { reload: async () => calls.push("reload") },
  setActive: async ({ organization }) => calls.push(organization),
};
let result;
const mocks = new Map([
  [
    "@clerk/clerk-react",
    {
      useClerk: () => clerk,
      useAuth: () => ({ isLoaded: true, isSignedIn: true }),
    },
  ],
  ["../../services/join", { join: async () => calls.push("rejoin") }],
  ["../../assets/logos/SCALE_logo.png", "scale.png"],
  [
    "../../services/licensing",
    {
      getStudentCheckoutStatus: async (id) => {
        calls.push(id);
        return result;
      },
    },
  ],
]);
const load = Module._load;
let Auth;
try {
  Module._load = function (name, ...rest) {
    return mocks.has(name) ? mocks.get(name) : load.call(this, name, ...rest);
  };
  Auth = require("../../apps/web/src/pages/Auth/Auth.tsx").default;
} finally {
  Module._load = load;
}
function open() {
  calls.length = 0;
  window.history.replaceState(
    null,
    "",
    "/?checkout=success&session_id=cs_known&orgId=wrong&classroomId=unrelated",
  );
  render(
    h(
      BrowserRouter,
      null,
      h(
        Routes,
        null,
        h(Route, { path: "/", element: h(Auth) }),
        h(Route, {
          path: "/classrooms/:id",
          element: h("p", null, "Classroom"),
        }),
      ),
    ),
  );
}
test.afterEach(() => cleanup());
test("the paid destination wins over stale URL and current school without another join", async () => {
  result = {
    status: "completed",
    enrollmentState: "enrolled",
    orgId: "org_paid",
    classroomId: "paid",
  };
  open();
  await screen.findByText("Classroom");
  assert.equal(window.location.pathname, "/classrooms/paid");
  assert.deepEqual(calls, ["cs_known", "reload", "org_paid"]);
});
test("a held pass cannot activate the URL classroom or trigger another checkout", async () => {
  result = { status: "completed", enrollmentState: "held" };
  open();
  await screen.findByText(/Payment received/);
  assert.deepEqual(calls, ["cs_known"]);
});
test("pending confirmation leaves an existing school alone", async () => {
  result = { status: "pending" };
  open();
  await waitFor(() => assert.deepEqual(calls, ["cs_known"]));
  assert.equal(window.location.pathname, "/");
});
