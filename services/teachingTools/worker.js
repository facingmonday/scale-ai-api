const { randomUUID } = require("node:crypto");
const File = require("../files/files.model");
const Challenge = require("../challenge/challenge.model");
const Event = require("../job/ledgerCompletionEvent.model");
const storage = require("../../lib/spaces");
const Run = require("./run.model");
const settings = require("./settings");
const { schedule, complete } = require("./schedule");
const { results, scope, identity, standings, digest } = require("./results");
const writer = require("./content");
const renderer = require("./render");

const titles = {
  lesson: "Lesson plan",
  guide: "Discussion guide",
  debrief: "Class debrief",
};
const lock = (run) => ({
  _id: run._id,
  ...identity(run),
  lease: run.lease,
  revision: run.revision,
});
const retryAfter = (ms) => new Date(Date.now() + ms);

async function valid(run, key) {
  const state = await settings.read(scope(run));
  if (!settings.allowed(state, key, run[key].requestedAt)) return false;
  return !!(await Run.exists(lock(run)));
}

async function removeObjects(bucket, keys) {
  for (const key of keys.filter(Boolean)) {
    try {
      if (
        !(await File.exists({ bucket, $or: [{ key }, { anonymousKey: key }] }))
      )
        await storage.deleteFile(bucket, key);
    } catch (error) {
      console.warn("Teaching file cleanup failed", error.name);
    }
  }
}

// Unique object names keep the last good download intact if rendering or a
// storage write fails. Both versions are private and share one Vault record.
async function publish(run, tool, fileTitle, bytes, anonymous, boards) {
  if (!(await valid(run, tool))) return "off";
  const ppt = tool === "debrief";
  const mimeType = ppt
    ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    : "application/pdf";
  const name =
    (titles[tool] + " - " + fileTitle)
      .replace(/[^\p{L}\p{N} ()._-]/gu, "")
      .slice(0, 110) + (ppt ? ".pptx" : ".pdf");
  const bucket = process.env.SPACES_BUCKET;
  if (!bucket) throw new Error("Configure the Vault bucket");
  const prefix = [
    "organizations",
    run.organization,
    "vault",
    run.classroomId,
    run.challengeId,
    randomUUID(),
  ].join("/");
  const key = prefix + (ppt ? ".pptx" : ".pdf");
  const anonymousKey = anonymous ? prefix + "-private.pptx" : null;
  const filter = { ...identity(run), teachingTool: tool };
  try {
    await storage.writeVaultFile(bucket, key, bytes, mimeType);
    if (anonymous)
      await storage.writeVaultFile(bucket, anonymousKey, anonymous, mimeType);
    if (!(await valid(run, tool))) {
      await removeObjects(bucket, [key, anonymousKey]);
      return "off";
    }
    const previous = await File.findOneAndUpdate(
      filter,
      {
        $set: {
          key,
          bucket,
          name,
          title: titles[tool] + " · " + fileTitle,
          mimeType,
          fileSize: bytes.length,
          type: "document",
          visibility: "teachers",
          anonymousKey,
          standingsHash: anonymous ? digest(boards) : null,
          outdated: false,
          updatedBy: "teaching-tools",
        },
        $setOnInsert: { ...filter, createdBy: "teaching-tools" },
      },
      { upsert: true, new: false, runValidators: true },
    ).lean();
    if (previous)
      await removeObjects(previous.bucket, [
        previous.key,
        previous.anonymousKey,
      ]);
    return "ready";
  } catch (error) {
    await removeObjects(bucket, [key, anonymousKey]);
    throw error;
  }
}

async function processRun(run) {
  const challenge = await Challenge.findOne({
    ...scope(run),
    _id: run.challengeId,
  }).lean();
  let concepts, evidence;
  async function sharedConcept() {
    const { input, hash } = await writer.context(run, challenge);
    if (run.concept && run.conceptSource === hash) return run.concept;
    const concept = await writer.identify(input);
    await Run.updateOne(lock(run), { $set: { concept, conceptSource: hash } });
    return concept;
  }
  async function generate(key) {
    if (!complete(challenge) || !(await valid(run, key))) return "off";
    if (key === "lesson") {
      const concept = await (concepts ||= sharedConcept());
      if (!(await valid(run, key))) return "off";
      const body = await writer.lesson(concept, challenge);
      return publish(run, key, concept.topic, renderer.lesson(concept, body));
    }
    const data = await (evidence ||= results(run));
    if (!data.count || !data.metrics.some((m) => m.current)) return "empty";
    if (key === "guide") {
      const concept = await (concepts ||= sharedConcept());
      if (!(await valid(run, key))) return "off";
      const body = await writer.guide(concept, data);
      return publish(
        run,
        key,
        challenge.title,
        renderer.guide(challenge, concept, body, data),
      );
    }
    const boards = await standings(run).catch((error) => {
      console.warn("Omitting unavailable standings", error.name);
      return [];
    });
    const plain = await renderer.debrief(challenge, data, []);
    if (!boards.length) return publish(run, key, challenge.title, plain);
    return publish(
      run,
      key,
      challenge.title,
      await renderer.debrief(challenge, data, boards),
      plain,
      boards,
    );
  }
  let retry = false;
  await Promise.all(
    settings.tools.map(async (key) => {
      if (!["pending", "working"].includes(run[key]?.status)) return;
      const attempts = (run[key].attempts || 0) + 1;
      const claim = await Run.updateOne(lock(run), {
        $set: { [key + ".status"]: "working", [key + ".attempts"]: attempts },
      });
      if (!claim.matchedCount) return;
      let status;
      try {
        status = await generate(key);
      } catch (error) {
        console.error(
          "Teaching tool generation failed",
          String(run._id),
          key,
          error.name,
          error.code,
        );
        status = attempts < 3 ? "pending" : "failed";
        if (status === "pending") retry = true;
      }
      await Run.updateOne(lock(run), { $set: { [key + ".status"]: status } });
    }),
  );
  await Run.updateOne(lock(run), {
    $set: { due: retry ? retryAfter(30000) : null, lease: null },
  });
}

// New completion events carry an independent durable dispatch marker. A
// delayed or failed legacy debrief cannot block the teaching files.
async function dispatchNext() {
  const event = await Event.findOneAndUpdate(
    {
      eventType: Event.EVENT_TYPES.CHALLENGE_LEDGERS_COMPLETE,
      teachingDue: { $lte: new Date() },
      teachingWorkspace: process.env.SCALE_WORKSPACE_ID || "local",
    },
    { $set: { teachingDue: retryAfter(60000) } },
    { sort: { teachingDue: 1 }, new: true },
  ).lean();
  if (!event) return false;
  const challenge = await Challenge.findOne({
    ...scope(event),
    _id: event.challengeId,
  }).lean();
  await schedule(challenge, { event });
  await Event.updateOne(
    { _id: event._id, ...identity(event) },
    { $unset: { teachingDue: 1 } },
  );
  return true;
}

async function workNext() {
  const run = await Run.findOneAndUpdate(
    {
      workspace: process.env.SCALE_WORKSPACE_ID || "local",
      due: { $lte: new Date() },
    },
    { $set: { lease: randomUUID(), due: retryAfter(600000) } },
    { sort: { due: 1 }, new: true },
  ).lean();
  if (!run) return false;
  await processRun(run);
  return true;
}

function start(ensureDbConnected) {
  // Each loop claims work atomically across worker replicas. Expiring leases
  // allow another replica to recover work after a process restart.
  function loop(next) {
    async function tick() {
      let more = false;
      try {
        await ensureDbConnected();
        more = await next();
      } catch (error) {
        console.error("Teaching tool worker failed", error.name, error.code);
      }
      setTimeout(tick, more ? 50 : 5000).unref();
    }
    void tick();
  }
  loop(dispatchNext);
  loop(workNext);
  loop(workNext);
}
module.exports = { start, dispatchNext, workNext };
