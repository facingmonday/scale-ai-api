const { createExecutor, publicRun } = require("../chatRuntime/execution");
const { createTools, assertTeacher } = require("./tools");
const { createProvider } = require("./provider");
function messageInput(run) {
  return `Selected context: ${JSON.stringify(run.context || {})}\nTeacher request:\n${run.prompt}`;
}
const executeTick = createExecutor({
  Run: require("./run.model"),
  Conversation: require("./conversation.model"),
  createTools,
  assertAccess: assertTeacher,
  createProvider,
  config: require("./config"),
  messageInput,
});
module.exports = { executeTick, publicRun, messageInput };
