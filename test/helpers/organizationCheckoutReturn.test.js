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
const { render, screen, cleanup, waitFor } = require("@testing-library/react");

const organization = { id: "org_test" };
const membership = { organization, role: "org:admin" };
const user = { organizationMemberships: [membership] };
const clerk = {};
const requests = [];
let status;
const mocks = new Map([
  [
    "@clerk/clerk-react",
    {
      useClerk: () => clerk,
      useOrganization: () => ({ organization }),
      useUser: () => ({ user }),
      useAuth: () => ({ isSignedIn: true }),
    },
  ],
  ["../config", {}],
  ["../services/base", { setTokenGetter() {} }],
  ["../services/auth", { getMe: async () => ({ activeClassroom: null }) }],
  ["../../../components/Layouts/BasicLayout", ({ children }) => children],
  [
    "@/services/licensing",
    {
      getSummary: async () => ({}),
      getSeatPools: async () => [],
      getSeatReservations: async () => [],
      getOrgCheckoutStatus: async (id) => {
        requests.push(id);
        return status;
      },
    },
  ],
]);
const load = Module._load;
let auth, Settings;
try {
  Module._load = function (name, ...rest) {
    return mocks.has(name) ? mocks.get(name) : load.call(this, name, ...rest);
  };
  auth = require("../../apps/web/src/context/AuthContext.tsx");
  mocks.set("@/context/AuthContext", auth);
  mocks.set(
    "@/components/BillingSeatsPanel",
    require("../../apps/web/src/components/BillingSeatsPanel.tsx"),
  );
  Settings =
    require("../../apps/web/src/pages/Teacher/Settings/Settings.tsx").default;
} finally {
  Module._load = load;
}

function Workspace() {
  const { isLoading } = auth.useAuth();
  if (isLoading) return null;
  return h(
    Routes,
    null,
    h(Route, { path: "/settings", element: h(Settings) }),
    h(Route, { path: "/", element: "Dashboard" }),
  );
}

function openReturn(role, result) {
  requests.length = 0;
  membership.role = role;
  status = result;
  window.history.replaceState(
    null,
    "",
    "/settings?tab=billing&checkout=success&session_id=cs_test_org",
  );
  render(h(BrowserRouter, null, h(auth.AuthProvider, null, h(Workspace))));
}
test.afterEach(cleanup);

test("an instructor without an active class sees the verified billing confirmation", async () => {
  openReturn("org:admin", "completed");
  await screen.findByText(/Payment received/);
  await waitFor(() => assert.equal(window.location.search, "?tab=billing"));
  assert.equal(window.location.pathname, "/settings");
  assert.deepEqual(requests, ["cs_test_org"]);
});

test("an unpaid return keeps its session for polling and never announces success", async () => {
  openReturn("org:admin", "pending");
  await screen.findByText(/Checking payment/);
  assert.deepEqual(requests, ["cs_test_org"]);
  assert.match(window.location.search, /session_id=cs_test_org/);
  assert.equal(screen.queryByText(/Payment received/), null);
});

test("a failed delayed payment reports that no seats were added", async () => {
  openReturn("org:admin", "failed");
  await screen.findByText(/Payment did not complete/);
  assert.equal(screen.queryByText(/Payment received/), null);
  assert.deepEqual(requests, ["cs_test_org"]);
});
