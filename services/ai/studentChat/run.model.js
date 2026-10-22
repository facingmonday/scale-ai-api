const mongoose = require("mongoose");
const baseSchema = require("../../../lib/baseSchema");

const schema = new mongoose.Schema({
  conversationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "StudentChatConversation",
    required: true,
  },
  classroomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Classroom",
    required: true,
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Member",
    required: true,
  },
  clientMessageId: { type: String, required: true },
  prompt: { type: String, required: true, maxlength: 8000 },
  context: { challengeId: String, draft: mongoose.Schema.Types.Mixed },
  status: {
    type: String,
    enum: [
      "queued",
      "working",
      "cancelling",
      "completed",
      "failed",
      "cancelled",
    ],
    default: "queued",
  },
  active: { type: Boolean, default: true },
  executionSlot: Number,
  accessSnapshot: { type: mongoose.Schema.Types.Mixed, required: true },
  sessionId: String,
  turnId: String,
  previousTurnId: String,
  sessionCreateRequestedAt: Date,
  submissionPrepared: { type: Boolean, default: false },
  sendRequestedAt: Date,
  submitted: { type: Boolean, default: false },
  startedAt: Date,
  completedAt: Date,
  cancelRequestedAt: Date,
  stopReason: String,
  progress: { type: String, default: "Queued" },
  output: { type: String, default: "" },
  error: String,
  usage: mongoose.Schema.Types.Mixed,
  model: String,
  durationMs: Number,
  attempts: { type: Number, default: 0 },
  retryCount: { type: Number, default: 0 },
  toolResults: { type: [mongoose.Schema.Types.Mixed], default: [] },
  nextCheckAt: { type: Date, default: Date.now },
  leaseToken: String,
  leaseUntil: Date,
}).add(baseSchema);

// The database, not the HTTP process, arbitrates simultaneous submissions.
schema.index(
  { conversationId: 1, active: 1 },
  { unique: true, partialFilterExpression: { active: true } },
);
schema.index({ conversationId: 1, clientMessageId: 1 }, { unique: true });
// Hold capacity for the entire provider turn, including between worker ticks.
schema.index(
  { executionSlot: 1 },
  {
    unique: true,
    partialFilterExpression: {
      active: true,
      executionSlot: { $type: "number" },
    },
  },
);
schema.index({ active: 1, nextCheckAt: 1, leaseUntil: 1 });
schema.index({ organization: 1, classroomId: 1, userId: 1, _id: -1 });
schema.index({ sessionId: 1, active: 1 });
module.exports = mongoose.model("StudentChatRun", schema);
