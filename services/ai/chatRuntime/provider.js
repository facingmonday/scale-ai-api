const OpenAI = require("openai");
// The installed SDK supports authenticated custom requests. Isolating the beta
// REST contract avoids upgrading unrelated simulation/image integrations.
function createProvider(
  { instructions, config, metadataKey, submissionPrefix },
  client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    timeout: 30000,
    maxRetries: 0,
    defaultHeaders: { "OpenAI-Beta": "agents=v1" },
  }),
) {
  const path = (sessionId, suffix = "") =>
    `/agents/sessions/${encodeURIComponent(sessionId)}${suffix}`;
  async function pages(url, query = {}) {
    const values = [];
    let after;
    do {
      const page = await client.get(url, {
        query: { limit: 100, ...query, ...(after ? { after } : {}) },
      });
      values.push(...(page.data || []));
      const next = page.has_more ? page.last_id || page.data?.at(-1)?.id : null;
      if (next && next === after)
        throw new Error("OpenAI returned a repeated pagination cursor");
      after = next;
    } while (after);
    return values;
  }
  return {
    async create(run, tools, input) {
      return client.post("/agents/sessions", {
        body: {
          agent: { model: run.model || config.model(), instructions, tools },
          environment: { type: "none" },
          metadata: { [metadataKey]: String(run._id) },
          input,
        },
      });
    },
    async findCreated(runId) {
      // Initial creation has no documented idempotency guarantee. Reconcile
      // metadata after an ambiguous response instead of issuing another create.
      const sessions = await pages("/agents/sessions", { order: "desc" });
      return sessions.find((s) => s.metadata?.[metadataKey] === String(runId));
    },
    retrieve: (sessionId) => client.get(path(sessionId)),
    turns: (sessionId) => pages(path(sessionId, "/turns"), { order: "desc" }),
    items: (sessionId, turnId) =>
      pages(path(sessionId, `/turns/${encodeURIComponent(turnId)}/items`), {
        order: "asc",
      }),
    send: (sessionId, runId, input) =>
      client.post(path(sessionId, "/events"), {
        headers: { "Idempotency-Key": `${submissionPrefix}-${runId}` },
        body: {
          events: [
            {
              type: "agent.session.input.message",
              input: [
                {
                  role: "user",
                  content: [{ type: "input_text", text: input }],
                },
              ],
            },
          ],
        },
      }),
    toolResult: (sessionId, action, result) =>
      client.post(path(sessionId, "/events"), {
        body: {
          events: [
            {
              type: "agent.session.input.tool_result",
              turn_id: action.turn_id,
              call_id: action.call_id,
              ...(result.success
                ? { success: true, output: JSON.stringify(result.output) }
                : { success: false, error: result.error }),
            },
          ],
        },
      }),
    cancel: (sessionId) =>
      client.post(path(sessionId, "/events"), {
        body: { events: [{ type: "agent.session.input.cancel" }] },
      }),
  };
}

function outputText(items) {
  const messages = items.filter(
    (item) => item.type === "message" && item.role === "assistant",
  );
  const final = messages.filter((item) => item.phase === "final_answer");
  return (final.length ? final : messages)
    .flatMap((item) =>
      (item.content || [])
        .filter((c) => c.type === "output_text")
        .map((c) => c.text),
    )
    .join("\n\n")
    .slice(0, 120000);
}
module.exports = { createProvider, outputText };
