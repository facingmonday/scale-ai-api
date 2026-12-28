const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");

const stripeCheckoutRecordSchema = new mongoose.Schema({
  stripeSessionId: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  type: {
    type: String,
    enum: ["org_seats", "student_seat"],
    required: true,
    index: true,
  },
  purchaserUserId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Member",
    index: true,
  },
  classroomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Classroom",
    index: true,
  },
  quantity: {
    type: Number,
    default: 1,
  },
  status: {
    type: String,
    enum: ["pending", "processing", "completed", "failed"],
    default: "pending",
    index: true,
  },
  processedAt: Date,
  // A paid receipt and a usable classroom are separate milestones.
  enrollmentState: {
    type: String,
    enum: ["waiting", "pending", "enrolled", "held", "blocked"],
  },
  enrollmentLease: String,
  enrollmentAttempts: { type: Number, default: 0 },
  nextCheckAt: Date,
  purchaseKey: String,
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {},
  },
}).add(baseSchema);

stripeCheckoutRecordSchema.index({ organization: 1, status: 1, type: 1 });

stripeCheckoutRecordSchema.index(
  { purchaseKey: 1 },
  { unique: true, sparse: true },
);
stripeCheckoutRecordSchema.index({ type: 1, nextCheckAt: 1 });

const StripeCheckoutRecord = mongoose.model(
  "StripeCheckoutRecord",
  stripeCheckoutRecordSchema,
);

module.exports = StripeCheckoutRecord;
