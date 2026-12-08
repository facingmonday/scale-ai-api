const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");

const schema = new mongoose.Schema({
  classroomId: { type: mongoose.Schema.Types.ObjectId, required: true },
  challengeId: { type: mongoose.Schema.Types.ObjectId, default: null },
  userId: { type: mongoose.Schema.Types.ObjectId, default: null },
  decisionId: { type: mongoose.Schema.Types.ObjectId, default: null },
  key: { type: String, required: true },
  action: {
    type: String,
    required: true,
    enum: [
      "submit",
      "update",
      "decision_generated",
      "first_view",
      "skipped",
      "decisions_reset",
    ],
  },
  at: { type: Date, required: true },
  actor: { type: String, required: true },
  source: { type: String, required: true },
  method: String,
  runId: String,
  policy: String,
  answers: mongoose.Schema.Types.Mixed,
}).add(baseSchema);
schema.index({ organization: 1, key: 1 }, { unique: true });
schema.index({ organization: 1, classroomId: 1, userId: 1, at: -1, _id: -1 });
schema.index({ organization: 1, classroomId: 1, challengeId: 1, userId: 1 });
module.exports = mongoose.model("StudentActivityEvent", schema);
