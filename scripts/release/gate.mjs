import assert from "node:assert/strict";
export const modes = ["student", "shared", "professor"];
export const routes = ["link", "email", "id"];
export const names = ["api", "webhooks", "web", "workers", "marketing"];
export function validateVersion(version, head) {
  assert(
    version.deployment && /^[a-f0-9]{40}$/.test(head),
    "Missing application version",
  );
  assert.deepEqual(Object.keys(version.components).sort(), [...names].sort());
  for (const name of names) {
    const sha = version.components[name];
    assert(/^[a-f0-9]{40}$/.test(sha), "Missing version of " + name);
    if (name !== "marketing")
      assert.equal(sha, head, "Dev must run the exact local release commit");
  }
}
export function validateTests(text) {
  const lines = text.split("\n");
  for (const mode of modes)
    for (const route of routes) {
      const label = "✔ enroll and return: " + mode + " / " + route + " (";
      assert(
        lines.some((line) => line.startsWith(label)),
        "Missing automated case " + mode + " / " + route,
      );
    }
  // Only accept the final node:test summary. Missing and skipped checks fail closed.
  const summary = text.slice(text.lastIndexOf("ℹ tests "));
  assert.match(summary, /^ℹ tests [1-9][0-9]*/);
  assert.equal(countFrom(summary, "pass"), countFrom(summary, "tests"));
  for (const key of ["fail", "cancelled", "skipped", "todo"])
    assert.equal(countFrom(summary, key), 0);
  return countFrom(summary, "tests");
}
function countFrom(summary, key) {
  return Number(summary.match(new RegExp("ℹ " + key + " (\\d+)"))?.[1]);
}
export function validateSandbox(version, report) {
  assert(report.run && !report.resumed, "Expected a fresh sandbox run");
  assert.equal(report.interrupted, true, "Missing interrupted return");
  assert.equal(report.multipleSchools, true, "Missing school switch");
  assert.deepEqual(report.version, version, "Dev changed while testing");
  assert.equal(report.checks.length, 9, "Missing sandbox checks");
  for (const mode of modes)
    for (const route of routes) {
      const key = mode + "-" + route;
      const check = report.checks.find((c) => c.key === key);
      assert(
        check &&
          check.students === (mode === "student" && route !== "link" ? 1 : 2),
        key + " missing students",
      );
      for (const item of ["arrival", "challenge", "roster", "balance"])
        assert.equal(check[item], true, key + " missing " + item);
    }
}
export async function gate({
  candidate,
  inspect,
  automated,
  sandbox,
  deploy,
  health,
}) {
  validateVersion(candidate.version, candidate.head);
  const tests = validateTests(await automated());
  const report = await sandbox();
  validateSandbox(candidate.version, report);
  assert.deepEqual(
    await inspect(),
    candidate,
    "Candidate changed after testing",
  );
  const released = await deploy(candidate.version);
  validateVersion(released, candidate.head);
  assert.deepEqual(
    released.components,
    candidate.version.components,
    "Unexpected deployed revision",
  );
  assert(await health(), "Service health check failed");
  return { tests, report, release: released };
}

const components = (spec) => [
  ...spec.services,
  ...spec.workers,
  ...spec.static_sites,
];
export function versionOf(app) {
  const d = app.active_deployment;
  assert(
    d?.phase === "ACTIVE" &&
      !app.in_progress_deployment &&
      !app.pending_deployment,
    "Expected a stable active deployment",
  );
  const version = {
    deployment: d.id,
    components: Object.fromEntries(
      components(d).map((c) => [c.name, c.source_commit_hash]),
    ),
  };
  assert.deepEqual(
    Object.keys(version.components).sort(),
    [...names].sort(),
    "Unexpected deployment components",
  );
  validateVersion(version, version.components.api);
  return version;
}

export function pinSources(spec, version, branch) {
  validateVersion(version, version.components.api);
  assert(
    spec.name === "scalelxp-prod" && /^scale-release-[0-9a-f-]+$/.test(branch),
  );
  const pins = new Map();
  const sources = components(spec);
  assert.deepEqual(sources.map((c) => c.name).sort(), [...names].sort());
  for (const { name, github } of sources) {
    const repo =
      "facingmonday/" +
      (name === "marketing" ? "scale-ai-com" : "scale-ai-api");
    assert.equal(github.repo, repo, "Unexpected repository");
    github.branch = branch;
    github.deploy_on_push = false;
    pins.set(repo, { repo, branch, sha: version.components[name] });
  }
  return [...pins.values()];
}
