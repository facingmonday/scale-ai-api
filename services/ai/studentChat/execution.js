const { createExecutor, publicRun } = require("../chatRuntime/execution");
const { createTools, assertRunAccess, hasSnapshotAccess } = require("./tools");
const { createProvider } = require("./provider");
const Conversation = require("./conversation.model");
function messageInput(run) {
  return `Selected context (draft, if present, is explicitly shared and UNSUBMITTED): ${JSON.stringify(run.context || {})}\nStudent request:\n${run.prompt}`;
}
const executeTick = createExecutor({
  Run: require("./run.model"),
  Conversation,
  createTools,
  assertAccess: assertRunAccess,
  createProvider,
  config: require("./config"),
  messageInput,
  conversationState: (run) => ({ accessSnapshot: run.accessSnapshot }),
  async prepareConversation(conversation, run, scope) {
    if (
      conversation.sessionId &&
      !hasSnapshotAccess(conversation.accessSnapshot, run.accessSnapshot)
    ) {
      await Conversation.updateOne(
        { _id: conversation._id, ...scope },
        { $set: { sessionId: null } },
      );
      return { ...conversation, sessionId: null };
    }
    return conversation;
  },
});
module.exports = { executeTick, publicRun, messageInput };
