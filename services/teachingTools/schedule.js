const Challenge = require("../challenge/challenge.model");
const File = require("../files/files.model");
const Run = require("./run.model");
const { scope, identity, definitions } = require("./results");
const settings = require("./settings");
const { fail } = require("../platform/staff");

function complete(challenge) {
  return !!(
    challenge?.week > 0 &&
    challenge.isPublished &&
    challenge.isClosed &&
    challenge.automatedProcessedAt &&
    !challenge.processingRun?.preparing &&
    ["processed", "feedbackReleased", "COMPLETED"].includes(
      challenge.automationStatus,
    )
  );
}

async function ensureRun(challenge, event) {
  const room = scope(challenge);
  const id = { ...room, challengeId: challenge._id };
  const existing = await Run.findOne(id).lean();
  if (existing) {
    // Regenerating a file uses the original definitions. Recalculating
    // the ledgers creates a new event and may change those definitions.
    if (!event || String(existing.definitionsEventId) === String(event._id))
      return existing;
    const metrics = await definitions(room);
    return Run.findOneAndUpdate(
      { ...id, definitionsEventId: { $ne: event._id } },
      { $set: { definitions: metrics, definitionsEventId: event._id } },
      { new: true },
    )
      .lean()
      .then((updated) => updated || Run.findOne(id).lean());
  }
  const [earlier, metrics] = await Promise.all([
    Challenge.find({
      ...room,
      _id: { $ne: challenge._id },
      week: { $gt: 0 },
      isPublished: true,
      isClosed: true,
      automatedProcessedAt: { $ne: null, $lte: challenge.automatedProcessedAt },
      automationStatus: { $in: ["processed", "feedbackReleased", "COMPLETED"] },
    })
      .select("_id")
      .sort({ automatedProcessedAt: 1, _id: 1 })
      .lean(),
    definitions(room),
  ]);
  return Run.findOneAndUpdate(
    id,
    {
      $setOnInsert: {
        ...id,
        rounds: [...earlier.map((c) => c._id), challenge._id],
        definitions: metrics,
        definitionsEventId: event?._id,
        createdBy: "teaching-tools",
        updatedBy: "teaching-tools",
      },
    },
    { upsert: true, new: true },
  ).lean();
}

async function schedule(
  challenge,
  { tool, event, actor = "teaching-tools", release = false } = {},
) {
  if (!complete(challenge)) {
    if (event || release) return;
    throw fail("Wait for results to finish calculating.", 409);
  }
  const run = await ensureRun(challenge, event);
  if (event && String(run.eventId) === String(event._id)) return;
  const state = await settings.read(scope(run));
  const requestedAt = event?.createdDate || new Date();
  const update = { updatedBy: actor };
  const filter = { _id: run._id, ...identity(run) };
  if (event) {
    filter.eventId = { $ne: event._id };
    update.eventId = event._id;
  }
  let pending = false;
  for (const key of tool ? [tool] : settings.tools) {
    if (!settings.allowed(state, key, requestedAt)) {
      if (!event && !release)
        throw fail("This teaching tool is disabled.", 403);
      update[key] = { status: "off" };
      continue;
    }
    if (event && key === "lesson" && run.lesson?.status === "ready") {
      const { hash } = await require("./content").context(run, challenge);
      if (hash === run.conceptSource) continue;
      await File.updateOne(
        { ...identity(run), teachingTool: key },
        { $set: { outdated: true } },
      );
    }
    if (tool && !release && ["pending", "working"].includes(run[key]?.status))
      return;
    update[key] = { status: "pending", requestedAt, attempts: 0 };
    pending = true;
  }
  if (pending) update.due = new Date();
  await Run.updateOne(filter, { $set: update, $inc: { revision: 1 } });
}

// Reruns preserve the original cutoff and any previously published files.
async function invalidate({ challengeId, organizationId }) {
  const filter = { organization: organizationId, rounds: challengeId };
  const ids = await Run.distinct("challengeId", filter);
  if (!ids.length) return;
  await Run.updateMany(filter, {
    $set: { "debrief.status": "outdated", "guide.status": "outdated" },
    $inc: { revision: 1 },
  });
  await File.updateMany(
    {
      organization: organizationId,
      challengeId: { $in: ids },
      teachingTool: { $in: ["debrief", "guide"] },
    },
    { $set: { outdated: true } },
  );
}

async function onRelease(challenge) {
  // Do not generate historical decks just because a switch was turned back on.
  const run = await Run.findOne({
    ...scope(challenge),
    challengeId: challenge._id,
  }).lean();
  if (
    ["ready", "working"].includes(run?.debrief?.status) &&
    settings.allowed(
      await settings.read(scope(run)),
      "debrief",
      run.debrief.requestedAt,
    )
  ) {
    await schedule(challenge, { tool: "debrief", release: true });
  }
}

module.exports = { complete, ensureRun, schedule, invalidate, onRelease };
