const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Webhook } = require("svix");
const { createProvider, outputText } = require("./provider");
const { verify } = require("../../webhooks/openai");

test("Agents transport uses beta session endpoints and stable message keys", async () => {
  const calls = [];
  const provider = createProvider({
    post: async (...args) => {
      calls.push(args);
      return { id: "sess_test" };
    },
  });
  await provider.create(
    { _id: "run1", model: "example-model" },
    [{ type: "function", name: "read" }],
    "Analyze",
  );
  await provider.send("sess_test", "run1", "Question");
  await provider.send("sess_test", "run1", "Question");
  await provider.toolResult(
    "sess_test",
    { turn_id: "turn1", call_id: "call1" },
    { success: true, output: { count: 2 } },
  );
  await provider.cancel("sess_test");
  assert.equal(calls[0][0], "/agents/sessions");
  assert.deepEqual(calls[0][1].body.environment, { type: "none" });
  assert.deepEqual(calls[0][1].body.metadata, { scale_teacher_run_id: "run1" });
  assert.equal(
    calls[1][1].headers["Idempotency-Key"],
    calls[2][1].headers["Idempotency-Key"],
  );
  assert.deepEqual(calls[3][1].body.events[0], {
    type: "agent.session.input.tool_result",
    turn_id: "turn1",
    call_id: "call1",
    success: true,
    output: '{"count":2}',
  });
  assert.equal(calls[4][1].body.events[0].type, "agent.session.input.cancel");
});

test("provider paginates saved items and prefers final answer to commentary", async () => {
  const calls = [];
  const provider = createProvider({
    get: async (path, options) => {
      calls.push([path, options]);
      return options.query.after
        ? {
            data: [
              {
                id: "b",
                type: "message",
                role: "assistant",
                phase: "final_answer",
                content: [{ type: "output_text", text: "Final report" }],
              },
            ],
            has_more: false,
          }
        : {
            data: [
              {
                id: "a",
                type: "message",
                role: "assistant",
                phase: "commentary",
                content: [{ type: "output_text", text: "Working" }],
              },
            ],
            has_more: true,
            last_id: "a",
          };
    },
  });
  const items = await provider.items("sess1", "turn1");
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1].query.after, "a");
  assert.equal(outputText(items), "Final report");
});

test("signed OpenAI webhooks reject tampering and expired timestamps", () => {
  const secret = `whsec_${Buffer.from("test-only-secret-for-webhook-signatures").toString("base64")}`;
  const signer = new Webhook(secret);
  const body = JSON.stringify({
    id: "event1",
    type: "agent.session.idle",
    data: { id: "sess1" },
  });
  const now = new Date();
  const headers = {
    "webhook-id": "event1",
    "webhook-timestamp": String(Math.floor(now.getTime() / 1000)),
    "webhook-signature": signer.sign("event1", now, body),
  };
  assert.equal(verify(body, headers, secret).data.id, "sess1");
  assert.throws(() => verify(body.replace("sess1", "sess2"), headers, secret));
  const old = new Date(Date.now() - 600000);
  assert.throws(() =>
    verify(
      body,
      {
        ...headers,
        "webhook-timestamp": String(Math.floor(old.getTime() / 1000)),
        "webhook-signature": signer.sign("event1", old, body),
      },
      secret,
    ),
  );
});
