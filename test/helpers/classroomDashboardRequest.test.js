const test = require("node:test");
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");

require("esbuild-register/dist/node").register({
  define: { "import.meta.env": "{}" },
});
const webRequire = createRequire(require.resolve("../../apps/web/package.json"));
const axios = webRequire("axios");
const TokenHandler = require("../../apps/web/src/services/base.tsx").default;
const classroomService = require("../../apps/web/src/services/classroom.tsx").default;
const { AuthenticationRequiredError } = require("../../apps/web/src/services/authenticatedRequest.ts");
const { REQUEST_DEADLINE_MS, RequestTimeoutError } = require("../../apps/web/src/utils/requestDeadline.ts");

const httpError = (status) => ({ isAxiosError: true, response: { status } });

test.beforeEach((t) => {
  t.mock.method(TokenHandler, "getCurrentOrganization", () => null);
});

for (const role of ["admin", "student"]) {
  const getDashboard = role === "admin"
    ? classroomService.getAdminDashboard
    : classroomService.getStudentDashboard;
  const dashboard = { students: 287 };
  const response = { data: role === "admin" ? dashboard : { success: true, data: dashboard } };

  test(`${role} dashboard recovers from one 401 using a fresh token`, async (t) => {
    const token = t.mock.method(TokenHandler, "getToken", async (options) =>
      options.skipCache ? "fresh-token" : "stale-token");
    const get = t.mock.method(axios, "get", async (url, options) => {
      assert.equal(new URL(url).pathname, `/v1/${role}/class/classroom/dashboard`);
      assert.ok(options.signal instanceof AbortSignal);
      if (options.headers.Authorization === "Bearer stale-token") throw httpError(401);
      assert.equal(options.headers.Authorization, "Bearer fresh-token");
      return response;
    });

    assert.deepEqual(await getDashboard("classroom"), dashboard);
    assert.equal(get.mock.callCount(), 2);
    assert.deepEqual(token.mock.calls.map(({ arguments: args }) => args[0]), [
      { skipCache: false }, { skipCache: true },
    ]);
  });

  test(`${role} dashboard stops after a persistent 401 and never sends without a session`, async (t) => {
    t.mock.method(TokenHandler, "getToken", async () => "invalid-token");
    const get = t.mock.method(axios, "get", async () => { throw httpError(401); });
    await assert.rejects(getDashboard("classroom"), AuthenticationRequiredError);
    assert.equal(get.mock.callCount(), 2);

    t.mock.method(TokenHandler, "getToken", async () => null);
    await assert.rejects(getDashboard("classroom"), AuthenticationRequiredError);
    assert.equal(get.mock.callCount(), 2);
  });

  test(`${role} dashboard does not retry permission, server or network errors`, async (t) => {
    t.mock.method(TokenHandler, "getToken", async () => "valid-token");
    let failure;
    const get = t.mock.method(axios, "get", async () => { throw failure; });
    for (const error of [httpError(403), httpError(500), new Error("offline")]) {
      failure = error;
      const calls = get.mock.callCount();
      await assert.rejects(getDashboard("classroom"), (value) => value === error);
      assert.equal(get.mock.callCount(), calls + 1);
    }
  });

  test(`${role} dashboard times out a pending response and aborts transport`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.method(TokenHandler, "getToken", async () => "valid-token");
    let transportSignal;
    let started;
    const requestStarted = new Promise((resolve) => { started = resolve; });
    t.mock.method(axios, "get", (_url, { signal }) => {
      transportSignal = signal;
      started();
      return new Promise(() => {});
    });
    const pending = getDashboard("classroom");
    const rejected = assert.rejects(pending, RequestTimeoutError);
    await requestStarted;
    t.mock.timers.tick(REQUEST_DEADLINE_MS);
    await rejected;
    assert.equal(transportSignal.aborted, true);
  });

  test(`${role} dashboard deadline covers token acquisition and prevents late requests`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let release;
    t.mock.method(TokenHandler, "getToken", () => new Promise((resolve) => { release = resolve; }));
    const get = t.mock.method(axios, "get", async () => response);
    const rejected = assert.rejects(getDashboard("classroom"), RequestTimeoutError);
    t.mock.timers.tick(REQUEST_DEADLINE_MS);
    await rejected;
    release("late-token");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(get.mock.callCount(), 0);
  });

  test(`${role} dashboard respects caller cancellation`, async (t) => {
    const controller = new AbortController();
    const reason = new Error("Classroom changed");
    controller.abort(reason);
    const token = t.mock.method(TokenHandler, "getToken", async () => "valid-token");
    const get = t.mock.method(axios, "get", async () => response);
    await assert.rejects(getDashboard("classroom", controller.signal), (error) => error === reason);
    assert.equal(token.mock.callCount(), 0);
    assert.equal(get.mock.callCount(), 0);
  });
}
