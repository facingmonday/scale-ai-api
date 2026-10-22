const { z } = require("zod");
const Conversation = require("./conversation.model");
const Run = require("./run.model");
const {
  createTools,
  assertStudent,
  error,
  id,
  contextSchema,
  visibleRecords,
  hasSnapshotAccess,
} = require("./tools");
const { publicRun } = require("./execution");
const config = require("./config");
// Tool output may be large and contains student records; public snapshots need
// only the final answer and sanitized tool failure summaries.
const publicFields =
  "clientMessageId prompt context status active progress output error createdDate completedAt durationMs toolResults.name toolResults.success toolResults.error accessSnapshot";

const submission = z
  .object({
    prompt: z.string().trim().min(1).max(config.maxPromptLength),
    clientMessageId: z.string().uuid(),
    context: contextSchema.default({}),
  })
  .strict();
function scopeOf(req) {
  return {
    organization: req.organization?._id || req.activeClassroom.organization,
    classroomId: req.activeClassroom._id,
    userId: req.user._id,
  };
}
function audit(req) {
  return { createdBy: req.clerkUser.id, updatedBy: req.clerkUser.id };
}
function handle(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status =
        err.statusCode ||
        (err.name === "ZodError" || err.name === "CastError" ? 400 : 500);
      res.status(status).json({
        error:
          status === 500
            ? "Unable to process student chat request"
            : err.name === "ZodError"
              ? "Invalid request"
              : err.message,
      });
    }
  };
}
exports.authorize = async (req, res, next) => {
  try {
    if (req.classroomRole !== "member")
      throw error("Student access is required", 403);
    await assertStudent(scopeOf(req));
    if (!config.enabled()) throw error("Student assistant is not enabled", 404);
    req.studentAccessSnapshot = (await visibleRecords(scopeOf(req))).snapshot;
    next();
  } catch (err) {
    res.status(err.statusCode || 500).json({
      error: err.statusCode ? err.message : "Unable to verify student access",
    });
  }
};
exports.history = handle(async (req, res) => {
  const scope = scopeOf(req);
  const conversation = await Conversation.findOne(scope).lean();
  const before = req.query.before ? id.parse(req.query.before) : null;
  const runs = conversation
    ? await Run.find({
        ...scope,
        conversationId: conversation._id,
        ...(before ? { _id: { $lt: before } } : {}),
      })
        .select(publicFields)
        .sort({ _id: -1 })
        .limit(51)
        .lean()
    : [];
  const hasMore = runs.length > 50;
  const page = runs.slice(0, 50);
  res.json({
    conversationId: conversation ? String(conversation._id) : null,
    runs: page
      .reverse()
      .map((run) => studentRun(run, req.studentAccessSnapshot)),
    hasMore,
    before: hasMore ? String(page[0]._id) : null,
  });
});
exports.rounds = handle(async (req, res) => {
  const tools = createTools(scopeOf(req));
  const result = await tools.execute("list_rounds", {
    page: req.query.page ? Number(req.query.page) : 1,
    limit: 50,
  });
  res.json(result);
});
exports.round = handle(async (req, res) => {
  const tools = createTools(scopeOf(req));
  res.json(
    await tools.execute("get_round", {
      challengeId: id.parse(req.params.challengeId),
    }),
  );
});
exports.submit = handle(async (req, res) => {
  if (!process.env.OPENAI_API_KEY)
    throw error("Student assistant is not configured", 503);
  const data = submission.parse(req.body);
  const scope = scopeOf(req);
  await createTools(scope).validateContext(data.context);
  let conversation;
  try {
    conversation = await Conversation.findOneAndUpdate(
      scope,
      { $setOnInsert: { ...scope, ...audit(req) } },
      { upsert: true, new: true },
    ).lean();
  } catch (err) {
    if (err.code !== 11000) throw err;
    conversation = await Conversation.findOne(scope).lean();
  }
  const key = {
    ...scope,
    conversationId: conversation._id,
    clientMessageId: data.clientMessageId,
  };
  let run = await Run.findOne(key).lean();
  if (
    run &&
    (run.prompt !== data.prompt ||
      JSON.stringify(run.context || {}) !== JSON.stringify(data.context))
  )
    throw error("Message ID was already used for a different request", 409);
  if (!run) {
    try {
      run = (
        await Run.create({
          ...key,
          ...audit(req),
          prompt: data.prompt,
          context: data.context,
          accessSnapshot: req.studentAccessSnapshot,
        })
      ).toObject();
    } catch (err) {
      if (err.code !== 11000) throw err;
      run = await Run.findOne(key).lean();
      if (!run)
        throw error(
          "A response is already in progress. Stop it or wait before sending another message.",
          409,
        );
      if (
        run.prompt !== data.prompt ||
        JSON.stringify(run.context || {}) !== JSON.stringify(data.context)
      )
        throw error("Message ID was already used for a different request", 409);
    }
  }
  // Mongo is the durable outbox. A queue outage must not lose an accepted run.
  void exports.enqueue(run._id).catch(() =>
    console.warn("Student chat queued for recovery", {
      runId: String(run._id),
    }),
  );
  res.status(202).json({ run: studentRun(run, req.studentAccessSnapshot) });
});
exports.run = handle(async (req, res) => {
  const run = await Run.findOne({
    _id: id.parse(req.params.runId),
    ...scopeOf(req),
  })
    .select(publicFields)
    .lean();
  if (!run) throw error("Run not found", 404);
  res.json({ run: studentRun(run, req.studentAccessSnapshot) });
});
exports.cancel = handle(async (req, res) => {
  const query = { _id: id.parse(req.params.runId), ...scopeOf(req) };
  await Run.updateOne(
    { ...query, active: true, cancelRequestedAt: null },
    {
      $set: {
        cancelRequestedAt: new Date(),
        status: "cancelling",
        progress: "Stopping…",
        nextCheckAt: new Date(),
      },
    },
  );
  const run = await Run.findOne(query).select(publicFields).lean();
  if (!run) throw error("Run not found", 404);
  res.json({ run: studentRun(run, req.studentAccessSnapshot) });
});
exports.events = handle(async (req, res) => {
  const query = { _id: id.parse(req.params.runId), ...scopeOf(req) };
  let run = await Run.findOne(query).select(publicFields).lean();
  if (!run) throw error("Run not found", 404);
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  let closed = false;
  let timer;
  res.on("close", () => {
    closed = true;
    clearTimeout(timer);
  });
  async function publish() {
    if (closed) return;
    try {
      await assertStudent(scopeOf(req));
      req.studentAccessSnapshot = (await visibleRecords(scopeOf(req))).snapshot;
      run = await Run.findOne(query).select(publicFields).lean();
      if (!run) {
        res.end();
        return;
      }
      // Each update is a full snapshot. Reconnect does not require delta replay.
      res.write(
        `data: ${JSON.stringify({ run: studentRun(run, req.studentAccessSnapshot) })}\n\n`,
      );
      if (!run.active) {
        res.end();
        return;
      }
      timer = setTimeout(publish, 2000);
    } catch {
      res.end();
    }
  }
  await publish();
});
function studentRun(run, current) {
  if (hasSnapshotAccess(run.accessSnapshot, current)) return publicRun(run);
  return {
    ...publicRun(run),
    prompt: "Earlier message",
    context: {},
    output: "",
    error:
      "This conversation included classroom information that is no longer available. Start a new message after the current task stops.",
    toolWarnings: [],
  };
}
exports.scopeOf = scopeOf;
exports.enqueue = (runId) =>
  require("../../../lib/queues/student-chat-worker").enqueueStudentChat(runId);
