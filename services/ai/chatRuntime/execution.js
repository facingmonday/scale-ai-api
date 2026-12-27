const { randomUUID } = require("node:crypto");
const { outputText } = require("./provider");
const terminal = new Set(["completed", "failed", "cancelled"]);
function publicRun(run) {
  return {
    id: String(run._id),
    clientMessageId: run.clientMessageId,
    prompt: run.prompt,
    context: run.context,
    status: run.status,
    active: run.active,
    progress: run.progress,
    output: run.output,
    error: run.error || null,
    createdAt: run.createdDate,
    completedAt: run.completedAt,
    durationMs: run.durationMs,
    toolWarnings: (run.toolResults || [])
      .filter((r) => !r.success)
      .map((r) => ({ tool: r.name, error: r.error })),
  };
}

function createExecutor({
  Run,
  Conversation,
  createTools,
  assertAccess,
  createProvider,
  config,
  messageInput,
  prepareConversation = async (conversation) => conversation,
  conversationState = () => ({}),
}) {
  async function executeTick(runId, dependencies = {}) {
    const leaseToken = randomUUID();
    let run = await Run.findOneAndUpdate(
      {
        _id: runId,
        active: true,
        $or: [{ leaseUntil: null }, { leaseUntil: { $lt: new Date() } }],
      },
      {
        $set: { leaseToken, leaseUntil: new Date(Date.now() + config.leaseMs) },
        $inc: { attempts: 1 },
      },
      { new: true },
    ).lean();
    if (!run) return;
    let provider;
    const scope = {
      organization: run.organization,
      classroomId: run.classroomId,
      userId: run.userId,
    };
    // Non-enumerable so conversation filters retain only their identity keys.
    if (run.platformActor) Object.defineProperty(scope,"platformActor",{value:run.platformActor});
    const tools = dependencies.tools || createTools(scope);
    const authorize = dependencies.authorize || assertAccess;
    const owned = { _id: run._id, leaseToken, active: true };
    let leaseLost = false;
    let nextDelay = config.pollMs;
    const heartbeat = setInterval(() => {
      Run.updateOne(owned, {
        $set: { leaseUntil: new Date(Date.now() + config.leaseMs) },
      })
        .then((r) => {
          if (!r.matchedCount) leaseLost = true;
        })
        .catch(() => {
          leaseLost = true;
        });
    }, 20000);
    heartbeat.unref?.();
    async function save(values) {
      if (leaseLost) throw new Error("Execution lease lost");
      const result = await Run.findOneAndUpdate(
        owned,
        { $set: values },
        { new: true },
      ).lean();
      if (!result) {
        leaseLost = true;
        throw new Error("Execution lease lost");
      }
      run = result;
    }
    async function finish(status, values = {}) {
      const completedAt = new Date();
      await save({
        ...values,
        status,
        active: false,
        progress:
          status === "completed"
            ? "Complete"
            : status === "cancelled"
              ? "Stopped"
              : "Unable to complete",
        completedAt,
        durationMs: completedAt - new Date(run.startedAt || run.createdDate),
      });
    }
    async function requestStop(reason) {
      await save({
        cancelRequestedAt: run.cancelRequestedAt || new Date(),
        stopReason: run.stopReason || reason,
        status: "cancelling",
        progress: "Stopping…",
      });
    }
    try {
      try {
        await authorize(scope, run);
      } catch (error) {
        if (error.statusCode !== 403) throw error;
        await requestStop("Assistant access changed or was revoked");
      }
      if (!config.enabled()) await requestStop("Assistant is disabled");
      if (
        run.startedAt &&
        Date.now() - new Date(run.startedAt).getTime() > config.maxDurationMs()
      )
        await requestStop("The execution time limit was reached");

      if (
        run.cancelRequestedAt &&
        !run.sessionCreateRequestedAt &&
        !run.sendRequestedAt &&
        !run.submitted
      ) {
        await finish(run.stopReason ? "failed" : "cancelled", {
          error: run.stopReason,
        });
        return;
      }
      if (!Number.isInteger(run.executionSlot)) {
        for (let slot = 0; slot < config.concurrency(); slot++) {
          try {
            await save({ executionSlot: slot });
            break;
          } catch (error) {
            if (error.code !== 11000) throw error;
          }
        }
        if (!Number.isInteger(run.executionSlot)) {
          await save({ progress: "Queued; waiting for available capacity…" });
          return;
        }
      }
      if (!run.startedAt)
        await save({ startedAt: new Date(), model: config.model() });
      provider = dependencies.provider || createProvider();

      if (!run.sessionId) {
        let conversation = await Conversation.findOne({
          _id: run.conversationId,
          ...scope,
        }).lean();
        if (!conversation)
          throw Object.assign(new Error("Conversation is unavailable"), {
            statusCode: 404,
          });
        conversation = await prepareConversation(conversation, run, scope);
        if (conversation.sessionId && !run.sessionCreateRequestedAt)
          await save({ sessionId: conversation.sessionId });
        else if (run.sessionCreateRequestedAt) {
          const recovered = await provider.findCreated(run._id);
          if (recovered) {
            await save({ sessionId: recovered.id, submitted: true });
            await Conversation.updateOne(
              { _id: run.conversationId, ...scope },
              { $set: { sessionId: recovered.id, ...conversationState(run) } },
            );
          } else {
            if (run.stopReason) {
              await finish("failed", {
                error:
                  "OpenAI did not confirm session creation before the execution limit. No result was saved.",
              });
              return;
            }
            await save({
              progress: "Verifying whether OpenAI accepted the request…",
            });
            return; // Never create a second session after an uncertain response.
          }
        } else if (run.cancelRequestedAt) {
          await finish(run.stopReason ? "failed" : "cancelled", {
            error: run.stopReason,
          });
          return;
        } else {
          await save({
            sessionCreateRequestedAt: new Date(),
            status: "working",
            progress: "Starting analysis…",
          });
          let session;
          try {
            session = await provider.create(
              run,
              tools.definitions,
              messageInput(run),
            );
          } catch (error) {
            // A definitive 4xx rejection did not create work. Ambiguous/network
            // outcomes are reconciled by metadata on the next recovery tick.
            if (
              error.status >= 400 &&
              error.status < 500 &&
              error.status !== 408
            )
              await finish("failed", {
                error:
                  "OpenAI rejected session creation. Check Agents API access and model configuration.",
              });
            throw error;
          }
          if (!session?.id)
            throw new Error("OpenAI did not return a session ID");
          await save({ sessionId: session.id, submitted: true });
          await Conversation.updateOne(
            { _id: run.conversationId, ...scope },
            { $set: { sessionId: session.id, ...conversationState(run) } },
          );
        }
      }

      // Repair a crash between saving the run's session ID and linking it to
      // the conversation, so the next teacher question keeps the same session.
      await Conversation.updateOne(
        { _id: run.conversationId, ...scope },
        { $set: { sessionId: run.sessionId, ...conversationState(run) } },
      );
      let session = await provider.retrieve(run.sessionId);
      if (session.status === "failed") {
        await Conversation.updateOne(
          { _id: run.conversationId, ...scope, sessionId: run.sessionId },
          { $set: { sessionId: null } },
        );
        await finish("failed", {
          error:
            "The OpenAI session failed. A new message will start a fresh session.",
        });
        return;
      }
      if (!run.submitted) {
        if (run.cancelRequestedAt && !run.sendRequestedAt) {
          await finish(run.stopReason ? "failed" : "cancelled", {
            error: run.stopReason,
          });
          return;
        }
        if (!run.submissionPrepared) {
          const turns = await provider.turns(run.sessionId);
          const previous = turns.find((turn) => !turn.subagent_id);
          if (previous && !terminal.has(previous.status))
            throw new Error("Previous OpenAI turn is still active");
          await save({
            previousTurnId: previous?.id || null,
            submissionPrepared: true,
          });
        }
        // A previous send may have succeeded before its acknowledgement was
        // saved. Adopt the new turn before considering an idempotent resend.
        const existingTurn = run.sendRequestedAt
          ? (await provider.turns(run.sessionId)).find(
              (item) => !item.subagent_id,
            )
          : null;
        if (!existingTurn || existingTurn.id === run.previousTurnId) {
          if (!run.sendRequestedAt) await save({ sendRequestedAt: new Date() });
          try {
            await provider.send(run.sessionId, run._id, messageInput(run));
          } catch (error) {
            if ([400, 422].includes(error.status)) {
              await finish("failed", {
                error:
                  "OpenAI rejected this message. Please revise the request and try again.",
              });
            }
            throw error;
          }
        }
        await save({
          submitted: true,
          status: "working",
          progress: "Analyzing classroom records…",
        });
      }

      const turns = await provider.turns(run.sessionId);
      const latestTurn = turns.find((t) => !t.subagent_id);
      const turn = run.turnId
        ? turns.find((t) => t.id === run.turnId)
        : latestTurn?.id !== run.previousTurnId
          ? latestTurn
          : null;
      if (turn && !run.turnId) await save({ turnId: turn.id });
      if (turn && terminal.has(turn.status)) {
        const output = outputText(await provider.items(run.sessionId, turn.id));
        const status = run.stopReason
          ? "failed"
          : turn.status === "completed" && !output
            ? "failed"
            : turn.status;
        await finish(status, {
          output,
          usage: turn.usage || null,
          error:
            run.stopReason ||
            (status === "failed"
              ? "The analysis did not complete. You can send a new message to try again."
              : null),
        });
        console.info("Assistant chat turn finished", {
          runId: String(run._id),
          status,
          durationMs: run.durationMs,
          usage: run.usage,
        });
        return;
      }

      // Cancellation can arrive while this tick is waiting on provider I/O.
      const current = await Run.findOne(owned)
        .select("cancelRequestedAt stopReason")
        .lean();
      if (current?.cancelRequestedAt) {
        run.cancelRequestedAt = current.cancelRequestedAt;
        run.stopReason = current.stopReason;
      }
      if (run.cancelRequestedAt) {
        await provider.cancel(run.sessionId);
        await save({
          status: "cancelling",
          progress: "Waiting for OpenAI to stop…",
        });
        return;
      }

      session = await provider.retrieve(run.sessionId);
      for (const action of session.required_actions || []) {
        if (leaseLost) return;
        const latest = await Run.findOne(owned)
          .select("cancelRequestedAt")
          .lean();
        if (!latest || latest.cancelRequestedAt) return;
        await authorize(scope, run);
        if (action.type !== "function_call") {
          await requestStop("The agent requested an unsupported capability");
          return;
        }
        if (run.turnId && action.turn_id !== run.turnId) continue;
        let result = (run.toolResults || []).find(
          (r) => r.turnId === action.turn_id && r.callId === action.call_id,
        );
        if (!result) {
          if (run.toolResults.length >= config.maxToolCalls()) {
            await requestStop("The tool usage limit was reached");
            return;
          }
          await save({
            progress: `Reading ${action.name.replaceAll("_", " ")}…`,
          });
          try {
            const args =
              typeof action.arguments === "string"
                ? JSON.parse(action.arguments)
                : action.arguments;
            const output = await tools.execute(action.name, args);
            if (Buffer.byteLength(JSON.stringify(output)) > 150000)
              throw new Error("Result is too large; request fewer records");
            result = {
              turnId: action.turn_id,
              callId: action.call_id,
              name: action.name,
              success: true,
              output,
            };
          } catch (error) {
            if (error.statusCode === 403) {
              await requestStop("Assistant access changed or was revoked");
              return;
            }
            result = {
              turnId: action.turn_id,
              callId: action.call_id,
              name: action.name,
              success: false,
              error:
                error.name === "ZodError"
                  ? "Invalid tool arguments"
                  : error.statusCode || /too large/.test(error.message)
                    ? error.message
                    : "Unable to read these records",
            };
          }
          // Store the result before acknowledging the call so recovery can resend it.
          await authorize(scope, run);
          await save({ toolResults: [...run.toolResults, result] });
        }
        await authorize(scope, run);
        await provider.toolResult(run.sessionId, action, result);
      }
      if (turn) {
        const output = outputText(await provider.items(run.sessionId, turn.id));
        await save({
          status: "working",
          output,
          progress: "Preparing the response…",
        });
      }
      await save({ retryCount: 0 });
    } catch (error) {
      if (!leaseLost && run.active) {
        if (error.status === 404 && run.sessionId) {
          await Conversation.updateOne(
            { _id: run.conversationId, ...scope, sessionId: run.sessionId },
            { $set: { sessionId: null } },
          );
          await finish("failed", {
            error: "The OpenAI session is no longer available.",
          });
        } else {
          const retryCount = (run.retryCount || 0) + 1;
          nextDelay = Math.min(
            60000,
            config.pollMs * 2 ** Math.min(retryCount, 5),
          );
          await save({
            retryCount,
            progress: run.cancelRequestedAt
              ? "Connection interrupted; waiting to confirm cancellation…"
              : "Connection interrupted; recovering saved work…",
          });
        }
      }
      // Do not log prompts, student records, API error bodies, or credentials.
      console.warn("Assistant chat tick needs recovery", {
        runId: String(runId),
        status: error.status || error.statusCode || null,
      });
    } finally {
      clearInterval(heartbeat);
      await Run.updateOne(
        { _id: runId, leaseToken },
        {
          $unset: { leaseToken: 1, leaseUntil: 1 },
          $set: { nextCheckAt: new Date(Date.now() + nextDelay) },
        },
      );
    }
  }
  return executeTick;
}
module.exports = { createExecutor, publicRun };
