const mongoose = require("mongoose");
const baseSchema = require("../../../lib/baseSchema");

const schema = new mongoose.Schema({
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
  accessSnapshot: mongoose.Schema.Types.Mixed,
  sessionId: { type: String, default: null },
}).add(baseSchema);
schema.index({ organization: 1, classroomId: 1, userId: 1 }, { unique: true });
schema.index({ sessionId: 1 }, { sparse: true });
module.exports = mongoose.model("StudentChatConversation", schema);
