const { test } = require("node:test");
const assert = require("node:assert/strict");

const values = {
  CLERK_PUBLISHABLE_KEY: "test-publishable",
  CLERK_SECRET_KEY: "test-clerk",
  CLERK_WEBHOOK_SECRET: "test-clerk-webhook",
  OPENAI_API_KEY: "test-openai",
  SENDGRID_API_KEY: "test-sendgrid",
  SPACES_API_KEY: "test-spaces",
  SPACES_API_SECRET: "test-spaces-secret",
  VITE_HELP_SCOUT_BEACON_ID: "test-beacon",
  TEACHER_ASSISTANT_ENABLED: "true",
  STUDENT_ASSISTANT_ENABLED: "true",
};

for (const environment of ["dev", "prod"]) {
  test(`${environment} can enable both assistants without an OpenAI webhook`, async () => {
    const { buildAppSpec } = await import("../../.do/app-spec.mjs");
    for (const secret of [undefined, ""]) {
      const spec = buildAppSpec(environment, {
        ...values,
        OPENAI_WEBHOOK_SECRET: secret,
      });
      const env = Object.fromEntries(
        spec.envs.map((item) => [item.key, item.value]),
      );
      assert.equal(env.MONGO_DB,"scale_"+environment+"_spring_2027");
      assert.equal(env.SCALE_WORKSPACE_ID,"spring-2027");
      assert.equal(env.OPENAI_WEBHOOK_SECRET, undefined);
      assert.equal(env.TEACHER_ASSISTANT_ENABLED, "true");
      assert.equal(env.STUDENT_ASSISTANT_ENABLED, "true");
      assert.equal(env.WORKERS_ENABLED, "true");
    }
  });

  test(`${environment} preserves an optional OpenAI signing secret`, async () => {
    const { buildAppSpec } = await import("../../.do/app-spec.mjs");
    const spec = buildAppSpec(environment, {
      ...values,
      OPENAI_WEBHOOK_SECRET: "test-optional-secret",
    });
    assert.deepEqual(
      spec.envs.find((item) => item.key === "OPENAI_WEBHOOK_SECRET"),
      {
        key: "OPENAI_WEBHOOK_SECRET",
        value: "test-optional-secret",
        scope: "RUN_TIME",
        type: "SECRET",
      },
    );
  });
}
