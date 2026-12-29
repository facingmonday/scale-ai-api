import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import dotenv from "dotenv";
import { buildAppSpec, getEnvironmentConfig } from "../../.do/app-spec.mjs";
import { gate, pinSources, versionOf } from "./gate.mjs";

const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const readEnv = (file) => dotenv.parse(fs.readFileSync(file));
const command = (program, args, input) => {
  const r = spawnSync(program, args, {
    input,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  // The app spec and diagnostics may contain secrets.
  if (r.status !== 0)
    throw Error(program + " " + args.slice(0, 2).join(" ") + " failed");
  return r.stdout.trim();
};
function findApp(target) {
  const name = getEnvironmentConfig(target).appName;
  const found = JSON.parse(
    command("doctl", ["apps", "list", "-o", "json"]),
  ).filter((a) => a.spec.name === name);
  assert(found.length === 1, "Expected one " + name + " app");
  return found[0];
}
function productionSpec() {
  const input = readEnv(".env.production");
  const spec = buildAppSpec("prod", input);
  const value = (k) => spec.envs.find((e) => e.key === k)?.value;
  assert(
    value("MONGO_DB") === "scale_prod_spring_2027" &&
      value("SCALE_WORKSPACE_ID") === "spring-2027",
    "Check Spring production isolation",
  );
  assert(
    input.CLERK_SECRET_KEY?.startsWith("sk_live_") &&
      input.CLERK_PUBLISHABLE_KEY?.startsWith("pk_live_") &&
      input.STRIPE_SECRET_KEY?.startsWith("sk_live_") &&
      input.STRIPE_SEAT_PRICE_ID &&
      input.STRIPE_WEBHOOK_SECRET,
    "Missing production sign-in or billing configuration",
  );
  const operator = readEnv(".env.development.local").SCALE_TEST_ADMIN_ID;
  assert(
    operator && !input.SCALE_PLATFORM_ADMIN_USER_IDS?.includes(operator),
    "The test operator is dev only",
  );
  return spec;
}
function inspect(apply) {
  const git = (...args) => command("git", args);
  assert(
    !git(
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--",
      ".",
      ":(exclude)output/",
    ),
    "Release requires a clean checkout",
  );
  const dev = findApp("dev");
  const candidate = {
    head: git("rev-parse", "HEAD"),
    version: versionOf(dev),
    devConfig: digest(dev.spec),
    local: digest([".env.development", ".env.development.local"].map(readEnv)),
  };
  for (const [repo, sha] of [
    ["scale-ai-api", candidate.head],
    ["scale-ai-com", candidate.version.components.marketing],
  ]) {
    const tip = command("gh", [
      "api",
      "repos/facingmonday/" + repo + "/git/ref/heads/develop",
      "--jq",
      ".object.sha",
    ]);
    assert.equal(tip, sha, "Waiting for dev to match " + repo);
  }
  if (apply) {
    const prod = findApp("prod");
    candidate.target = {
      id: prod.id,
      version: versionOf(prod),
      current: digest(prod.spec),
      requested: digest(productionSpec()),
    };
  }
  return candidate;
}
async function healthy(target) {
  const config = getEnvironmentConfig(target);
  for (const address of [
    config.appDomain,
    config.apiDomain + "/health-check",
    config.webhookDomain,
    config.marketingDomain,
  ]) {
    const response = await fetch("https://" + address, {
      signal: AbortSignal.timeout(20000),
    });
    assert(response.ok, "Unhealthy " + address);
    await response.body?.cancel();
    console.log("Healthy", address);
  }
  return true;
}

function rollOut(candidate, id) {
  const spec = productionSpec();
  const pins = pinSources(spec, candidate.version, "scale-release-" + id);
  const github = (...args) => command("gh", ["api", ...args]);
  for (const { repo, branch, sha } of pins) {
    github(
      "--method",
      "POST",
      "repos/" + repo + "/git/refs",
      "-f",
      "ref=refs/heads/" + branch,
      "-f",
      "sha=" + sha,
    );
  }
  const input = JSON.stringify(spec);
  command("doctl", ["apps", "spec", "validate", "-"], input);
  for (const { repo, branch, sha } of pins) {
    assert.equal(
      github(
        "repos/" + repo + "/git/ref/heads/" + branch,
        "--jq",
        ".object.sha",
      ),
      sha,
      "Release reference changed",
    );
  }
  assert.deepEqual(
    inspect(true),
    candidate,
    "Inputs changed before deployment",
  );
  command(
    "doctl",
    [
      "apps",
      "update",
      candidate.target.id,
      "--spec",
      "-",
      "--update-sources",
      "--wait",
      "-o",
      "json",
    ],
    input,
  );
  const prod = findApp("prod");
  assert(prod.id === candidate.target.id);
  const deployed = versionOf(prod);
  assert.notEqual(
    deployed.deployment,
    candidate.target.version.deployment,
    "No new release",
  );
  for (const c of [
    ...prod.spec.services,
    ...prod.spec.workers,
    ...prod.spec.static_sites,
  ]) {
    assert(
      !c.github.deploy_on_push && c.github.branch === "scale-release-" + id,
      "Unexpected automatic production deployment",
    );
  }
  return deployed;
}

export async function runRelease(root, apply) {
  process.chdir(root);
  const id = randomUUID();
  const target = apply ? "prod" : "dev";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scale-release-"));
  const candidate = inspect(apply);
  const record = {
    id,
    target,
    started: new Date().toISOString(),
    version: candidate.version,
    devConfig: candidate.devConfig,
    productionConfig: candidate.target?.requested,
    status: "testing",
  };
  const write = () =>
    fs.writeFileSync(
      path.join(dir, "release.json"),
      JSON.stringify(record, null, 2),
      { mode: 0o600 },
    );
  console.log("Release evidence", dir);
  console.log(target, JSON.stringify(candidate.version));
  write();
  function check(script) {
    console.log("Running", script);
    const file = path.join(dir, script + ".log");
    const fd = fs.openSync(file, "wx", 0o600);
    const env = {
      ...process.env,
      NO_COLOR: "1",
      SCALE_SANDBOX_DIR: dir,
      SCALE_RELEASE_ID: id,
    };
    delete env.FORCE_COLOR;
    for (const key of Object.keys(env)) {
      if (
        /^(STRIPE_|CLERK_|SCALE_TEST_ADMIN_|SCALE_PLATFORM_ADMIN_|MONGO_|OPENAI_|SENDGRID_|REDIS_|GH_TOKEN|GITHUB_TOKEN)/.test(
          key,
        )
      )
        delete env[key];
    }
    try {
      const result = spawnSync("npm", ["run", script], {
        env,
        stdio: ["ignore", fd, fd],
      });
      if (result.status !== 0) throw Error(script + " failed. Review " + file);
      return stripVTControlCharacters(fs.readFileSync(file, "utf8"));
    } finally {
      fs.closeSync(fd);
    }
  }
  try {
    const result = await gate({
      releaseId: id,
      candidate,
      inspect: () => inspect(apply),
      automated: () => {
        check("build:web");
        return check("test:unit");
      },
      sandbox: () => {
        assert.deepEqual(
          inspect(apply),
          candidate,
          "Inputs changed before sandbox",
        );
        assert(
          !fs.existsSync(path.join(dir, "progress.json")) &&
            !fs.existsSync(path.join(dir, "verified.json")),
          "Fresh sandbox required",
        );
        check("test:release-matrix");
        return JSON.parse(fs.readFileSync(path.join(dir, "verified.json")));
      },
      deploy: () => {
        record.status = apply ? "deploying" : "verifying dev";
        write();
        if (!apply) {
          const dev = findApp("dev");
          assert.equal(dev.id, "0d285f0a-fd5b-49cf-8c1c-44ea8f1fc349");
          assert.deepEqual(versionOf(dev), candidate.version);
          command("doctl", [
            "apps",
            "create-deployment",
            dev.id,
            "--wait",
            "-o",
            "json",
          ]);
          const result = versionOf(findApp("dev"));
          assert.notEqual(
            result.deployment,
            candidate.version.deployment,
            "No new rehearsal deployment",
          );
          return result;
        }
        return rollOut(candidate, id);
      },
      health: () => healthy(target),
    });
    assert.deepEqual(
      versionOf(findApp(target)),
      result.release,
      "Target changed during health checks",
    );
    if (apply) {
      command("gh", [
        "api",
        "--method",
        "POST",
        "repos/facingmonday/scale-ai-api/statuses/" + candidate.head,
        "-f",
        "state=success",
        "-f",
        "context=SCALE verified production release",
        "-f",
        "description=Verified deployment " + id,
      ]);
    }
    Object.assign(record, result, { status: apply ? "deployed" : "rehearsed" });
    console.log(
      record.status,
      result.tests,
      "automated tests,",
      result.report.checks.length,
      "browser scenarios,",
      result.report.stripeApi.sessions.length,
      "Stripe sandbox API sessions, simulated payment confirmations",
    );
  } catch (error) {
    record.failedAt = record.status;
    record.status = "failed";
    throw error;
  } finally {
    record.finished = new Date().toISOString();
    write();
  }
}
