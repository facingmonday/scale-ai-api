const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");
const schema = new mongoose.Schema({
  classroomId: { type: mongoose.Schema.Types.ObjectId, required: true },
  challengeId: { type: mongoose.Schema.Types.ObjectId, required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  firstViewedAt: { type: Date, required: true },
  lastViewedAt: { type: Date, required: true },
}).add(baseSchema);
schema.index(
  { organization: 1, classroomId: 1, challengeId: 1, userId: 1 },
  { unique: true },
);
module.exports = mongoose.model("StudentChallengeView", schema);
