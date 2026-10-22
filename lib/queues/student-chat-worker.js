const Run = require("../../services/ai/studentChat/run.model");
const { executeTick } = require("../../services/ai/studentChat/execution");
const { ensureMongoConnected } = require("../mongo-connection");
const config = require("../../services/ai/studentChat/config");

async function enqueueStudentChat(runId) {
  const { queues } = require("./index");
  const jobId = `student-chat-${runId}`;
  const existing = await queues.studentChat.getJob(jobId);
  if (existing) {
    if ((await existing.getState()) === "failed") await existing.retry();
    return existing;
  }
  return queues.studentChat.add(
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
async function recoverStudentChats(enqueue = enqueueStudentChat) {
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
function initStudentChatWorker() {
  if (started) return;
  started = true;
  const { queues } = require("./index");
  queues.studentChat.process("tick", config.concurrency(), async (job) => {
    await ensureMongoConnected();
    await executeTick(job.data.runId);
  });
  let recovering = false;
  const recover = async () => {
    if (recovering) return;
    recovering = true;
    try {
      await ensureMongoConnected();
      await recoverStudentChats();
    } catch {
      console.warn("Student chat recovery will retry");
    } finally {
      recovering = false;
    }
  };
  void recover();
  const timer = setInterval(recover, config.pollMs);
  timer.unref?.();
}
module.exports = {
  enqueueStudentChat,
  recoverStudentChats,
  initStudentChatWorker,
};
