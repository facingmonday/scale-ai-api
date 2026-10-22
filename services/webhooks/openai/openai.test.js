const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const router = require("./index");
const TeacherRun = require("../../ai/teacherChat/run.model");
const StudentRun = require("../../ai/studentChat/run.model");

test("an unconfigured OpenAI webhook is disabled and never updates assistant runs", async (t) => {
  const previous = process.env.OPENAI_WEBHOOK_SECRET;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_WEBHOOK_SECRET;
    else process.env.OPENAI_WEBHOOK_SECRET = previous;
  });
  for (const model of [TeacherRun, StudentRun]) {
    t.mock.method(model, "updateMany", () => {
      assert.fail("A disabled webhook must not change run state");
    });
  }
  const app = express();
  app.use("/v1/webhooks/openai", router);
  for (const secret of [undefined, ""]) {
    if (secret === undefined) delete process.env.OPENAI_WEBHOOK_SECRET;
    else process.env.OPENAI_WEBHOOK_SECRET = secret;
    const response = await request(app)
      .post("/v1/webhooks/openai")
      .send({ type: "agent.session.idle", data: { id: "session" } })
      .expect(404);
    assert.equal(response.body.error, "OpenAI webhook is disabled");
  }
});
