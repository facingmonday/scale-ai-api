const Run = require("../../services/ai/teacherChat/run.model");
const { executeTick } = require("../../services/ai/teacherChat/execution");
const { ensureMongoConnected } = require("../mongo-connection");
const config = require("../../services/ai/teacherChat/config");

async function enqueueTeacherChat(runId) {
  const { queues } = require("./index");
  const jobId = `teacher-chat-${runId}`;
  const existing = await queues.teacherChat.getJob(jobId);
  if (existing) {
    if ((await existing.getState()) === "failed") await existing.retry();
    return existing;
  }
  return queues.teacherChat.add(
    "tick",
    { runId: String(runId) },
    {
      jobId,
      removeOnComplete: true,
      removeOnFail: 50,
      attempts: 3,
      backoff: { type: "exponential", delay: 3000 },
    },
  );
}
// Primary polling path, including when OpenAI webhooks are not configured.
async function recoverTeacherChats(enqueue = enqueueTeacherChat) {
  const now = new Date();
  const runs = await Run.find({
    active: true,
    nextCheckAt: { $lte: now },
    $or: [{ leaseUntil: null }, { leaseUntil: { $lt: now } }],
  })
    .sort({ nextCheckAt: 1 })
    .limit(100)
    .select("_id")
    .lean();
  await Promise.all(runs.map((run) => enqueue(run._id)));
}
let started = false;
function initTeacherChatWorker() {
  if (started) return;
  started = true;
  const { queues } = require("./index");
  queues.teacherChat.process("tick", config.concurrency(), async (job) => {
    await ensureMongoConnected();
    await executeTick(job.data.runId);
  });
  let recovering = false;
  const recover = async () => {
    if (recovering) return;
    recovering = true;
    try {
      await ensureMongoConnected();
      await recoverTeacherChats();
    } catch {
      console.warn("Teacher chat recovery will retry");
    } finally {
      recovering = false;
    }
  };
  void recover();
  const timer = setInterval(recover, config.pollMs);
  timer.unref?.();
}
module.exports = {
  enqueueTeacherChat,
  recoverTeacherChats,
  initTeacherChatWorker,
};
