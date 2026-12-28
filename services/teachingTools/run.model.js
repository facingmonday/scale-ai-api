const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");
const { tools } = require("./settings");
const { ObjectId, Mixed } = mongoose.Schema.Types;

const task = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: [
        "pending",
        "working",
        "ready",
        "failed",
        "empty",
        "off",
        "outdated",
      ],
    },
    requestedAt: Date,
    attempts: Number,
  },
  { _id: false },
);

const schema = new mongoose.Schema({
  classroomId: { type: ObjectId, required: true },
  challengeId: { type: ObjectId, required: true },
  workspace: {
    type: String,
    default: () => process.env.SCALE_WORKSPACE_ID || "local",
  },
  eventId: ObjectId,
  definitionsEventId: ObjectId,
  rounds: [ObjectId],
  definitions: [Mixed],
  concept: Mixed,
  conceptSource: String,
  ...Object.fromEntries(tools.map((key) => [key, task])),
  // A single lease lets the lesson and guide share the same concept extraction.
  due: Date,
  lease: String,
  revision: { type: Number, default: 0 },
}).add(baseSchema);
schema.index(
  { organization: 1, classroomId: 1, challengeId: 1 },
  { unique: true },
);
schema.index({ workspace: 1, due: 1 });
schema.index({ organization: 1, rounds: 1 });
module.exports =
  mongoose.models.TeachingRun || mongoose.model("TeachingRun", schema);
