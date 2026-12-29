const { test } = require("node:test");
const assert = require("node:assert/strict");
const release = import("../../scripts/release/gate.mjs");
const head = "a".repeat(40);
const version = {
  deployment: "dev",
  components: {
    api: head,
    workers: head,
    web: head,
    webhooks: head,
    marketing: "b".repeat(40),
  },
};
const candidate = { version, head, devConfig: "config" };
async function fixture() {
  const { modes, routes } = await release;
  const checks = [];
  const cases = [];
  const sessions = [];
  for (const mode of modes)
    for (const route of routes) {
      cases.push("✔ enroll and return: " + mode + " / " + route + " (10ms)");
      const ids = mode === "student" ? ["student"] : ["student", "prepaid"];
      if (mode === "student" && route === "link") ids.push("interrupted");
      if (mode === "shared" && route === "link") ids.push("switch");
      for (const kind of ids)
        sessions.push({
          scenario: mode + "-" + route,
          kind,
          sessionHash: String(sessions.length).padStart(64, "0"),
          price: true,
          metadata: true,
          redirects: true,
          expired: true,
          fulfilled: true,
          replayed: true,
        });
      checks.push({
        key: mode + "-" + route,
        students: mode === "student" && route !== "link" ? 1 : 2,
        arrival: true,
        roster: true,
        balance: true,
        challenge: true,
      });
    }
  const log =
    cases.join("\n") +
    "\nℹ tests 9\nℹ pass 9\nℹ fail 0\nℹ skipped 0\nℹ cancelled 0\nℹ todo 0\n";
  const report = {
    run: "abcdef12-3",
    resumed: false,
    releaseId: "fresh",
    devMfa: true,
    checkoutMode: "isolated",
    stripeApi: {
      sandbox: true,
      amount: 2499,
      currency: "usd",
      price: true,
      webhook: true,
      sessions,
    },
    version,
    checks,
    interrupted: true,
    multipleSchools: true,
  };
  let deployments = 0;
  return {
    log,
    report,
    count: () => deployments,
    options: {
      releaseId: "fresh",
      candidate,
      automated: () => log,
      sandbox: () => report,
      inspect: () => candidate,
      deploy: async (v) => {
        deployments++;
        return { ...v, deployment: "new" };
      },
      health: async () => true,
    },
  };
}
test("the release runs both suites and deploys exactly the tested revisions once", async () => {
  const { gate } = await release;
  const f = await fixture();
  const result = await gate(f.options);
  assert.equal(result.tests, 9);
  assert.equal(result.release.deployment, "new");
  assert.equal(f.count(), 1);
});
test("failed, missing, skipped and stale checks cannot publish a release", async () => {
  const { gate } = await release;
  for (const change of [
    (f) => (f.options.automated = () => f.log.replace("fail 0", "fail 1")),
    (f) =>
      (f.options.automated = () => f.log.replace("skipped 0", "skipped 1")),
    (f) =>
      (f.options.automated = () =>
        f.log.replace("professor / id", "professor / email")),
    (f) => (f.options.automated = () => ""),
    (f) => f.report.checks.pop(),
    (f) => delete f.report.stripeApi,
    (f) => (f.report.releaseId = "previous-release"),
    (f) => (f.report.devMfa = false),
    (f) => (f.report.checkoutMode = "operator"),
    (f) => (f.report.stripeApi.sandbox = false),
    (f) => (f.report.stripeApi.webhook = false),
    (f) => (f.report.stripeApi.price = false),
    (f) => (f.report.stripeApi.amount = 0),
    (f) => delete f.report.stripeApi.currency,
    (f) => f.report.stripeApi.sessions.pop(),
    (f) => (f.report.stripeApi.sessions[0].scenario = "shared-email"),
    (f) =>
      (f.report.stripeApi.sessions[0].sessionHash =
        f.report.stripeApi.sessions[1].sessionHash),
    ...[
      "expired",
      "metadata",
      "price",
      "redirects",
      "fulfilled",
      "replayed",
    ].map((k) => (f) => delete f.report.stripeApi.sessions[3][k]),
    (f) => (f.report.checks[0].arrival = false),
    (f) => (f.report.checks[5].students = 1),
    (f) => (f.report.resumed = true),
    (f) => delete f.report.resumed,
    (f) => (f.report.interrupted = false),
    (f) => (f.report.multipleSchools = false),
    (f) => (f.report.version = { ...version, deployment: "superseded" }),
    (f) => (f.options.inspect = () => ({ ...candidate, devConfig: "changed" })),
    (f) => (f.options.candidate = { ...candidate, head: "0".repeat(40) }),
    (f) =>
      (f.options.sandbox = () => {
        throw Error("Stripe unavailable");
      }),
  ]) {
    const f = await fixture();
    change(f);
    await assert.rejects(gate(f.options));
    assert.equal(f.count(), 0);
  }
});
test("a version mismatch or unhealthy service fails rollout verification", async () => {
  const { gate } = await release;
  const { options } = await fixture();
  await assert.rejects(
    gate({
      ...options,
      deploy: () => ({
        ...version,
        components: { ...version.components, marketing: head },
      }),
    }),
    /revision/,
  );
  await assert.rejects(gate({ ...options, health: () => false }), /health/);
});
test("only dev follows pushes and both production sources pin to tested commits", async () => {
  const { pinSources } = await release;
  const { buildAppSpec } = await import("../../.do/app-spec.mjs");
  const values = new Proxy({}, { get: () => "example" });
  const sources = (s) => [...s.services, ...s.workers, ...s.static_sites];
  assert(
    sources(buildAppSpec("dev", values)).every(
      (c) => c.github.deploy_on_push === true,
    ),
  );
  const prod = buildAppSpec("prod", values);
  assert(sources(prod).every((c) => c.github.deploy_on_push === false));
  const pins = pinSources(prod, version, "scale-release-123");
  assert.equal(pins.length, 2);
  assert.equal(pins.find((p) => p.repo.endsWith("-api")).sha, head);
  assert.equal(
    pins.find((p) => p.repo.endsWith("-com")).sha,
    version.components.marketing,
  );
  assert(
    sources(prod).every(
      (c) =>
        c.github.branch === "scale-release-123" && !c.github.deploy_on_push,
    ),
  );
});
