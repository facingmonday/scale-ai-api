const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");
const { dispatchRecoveryIndex } = require("./lib/recoveryQueries");

const simulationJobSchema = new mongoose.Schema({
  classroomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Classroom",
    required: true,
  },
  challengeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Challenge",
    required: true,
  },
  decisionId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Decision",
    required: false,
    default: null,
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Member",
    required: true,
  },
  purpose: {
    type: String,
    enum: ["standard", "replacement"],
    default: "standard",
  },
  replacementId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "EvaluationReplacement",
    default: null,
  },
  processingRunId: { type: String, default: null },
  simulationMode: { type: String, enum: ["direct", "batch"] },
  simulationConcurrency: { type: Number, min: 1, max: 20 },
  dispatchReserved: { type: Boolean, default: false },
  status: {
    type: String,
    enum: ["pending", "running", "completed", "failed", "cancelled"],
    default: "pending",
    required: true,
  },
  attempts: {
    type: Number,
    default: 0,
    min: 0,
  },
  error: {
    type: String,
    default: null,
  },
  startedAt: {
    type: Date,
    default: null,
  },
  completedAt: {
    type: Date,
    default: null,
  },
  dryRun: {
    type: Boolean,
    default: false,
  },
  suppressNotifications: {
    type: Boolean,
    default: false,
  },
  // Prepared OpenAI payload for individual or batch processing.
  // Stored as schema-light to allow OpenAI SDK shape changes without migrations.
  openaiRequest: {
    type: mongoose.Schema.Types.Mixed,
    default: null,
  },
  // Raw (pre-hardening) prompt messages for audit/debug.
  openaiRequestRawMessages: {
    type: mongoose.Schema.Types.Mixed,
    default: null,
  },
  openaiRequestPreparedAt: {
    type: Date,
    default: null,
  },
  // Snapshot of variables/prior metric state used to write ledger entries later during batch ingestion
  calculationContextSnapshot: {
    type: mongoose.Schema.Types.Mixed,
    default: null,
  },
  // Batch tracking (one job item within a challenge-level batch)
  batch: {
    openaiBatchId: { type: String, default: null, index: true },
    inputFileId: { type: String, default: null },
    outputFileId: { type: String, default: null },
    errorFileId: { type: String, default: null },
    submittedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  ledgerEntryId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "LedgerEntry",
    default: null,
  },
  ledgerCompletionTracking: {
    type: Boolean,
    default: false,
    index: true,
  },
  ledgerCompletionReconciledAt: {
    type: Date,
    default: null,
  },
  history: {
    type: [
      new mongoose.Schema(
        {
          action: { type: String, required: true },
          at: { type: Date, default: Date.now, required: true },
          actor: { type: String, default: null },
          details: { type: mongoose.Schema.Types.Mixed, default: null },
        },
        { _id: false },
      ),
    ],
    default: [],
  },
}).add(baseSchema);

// Compound indexes for performance
simulationJobSchema.index({ challengeId: 1, userId: 1 }, { unique: true });
simulationJobSchema.index({ status: 1 });
simulationJobSchema.index(dispatchRecoveryIndex.key, dispatchRecoveryIndex.options);
simulationJobSchema.index({ challengeId: 1, status: 1 });
simulationJobSchema.index({
  challengeId: 1,
  processingRunId: 1,
  status: 1,
  dispatchReserved: 1,
  createdDate: 1,
});
simulationJobSchema.index({ classroomId: 1, userId: 1 });
simulationJobSchema.index({ organization: 1, challengeId: 1 });
simulationJobSchema.index({ decisionId: 1 });
simulationJobSchema.index({ "batch.openaiBatchId": 1, status: 1 });

// Static methods

/**
 * Create a simulation job
 * @param {Object} input - Job data
 * @param {string} organizationId - Organization ID
 * @param {string} clerkUserId - Clerk user ID for createdBy/updatedBy
 * @returns {Promise<Object>} Created job
 */
simulationJobSchema.statics.createJob = async function (
  input,
  organizationId,
  clerkUserId,
) {
  // Check if job already exists
  const existing = await this.findOne({
    challengeId: input.challengeId,
    userId: input.userId,
  });

  if (existing) {
    // Reset existing job if it exists
    if (
      input.preserveExisting &&
      existing.processingRunId === input.processingRunId
    )
      return existing;
    existing.processingRunId = input.processingRunId || null;
    existing.purpose = input.purpose || "standard";
    existing.replacementId = input.replacementId || null;
    existing.simulationMode = input.simulationMode;
    existing.simulationConcurrency = input.simulationConcurrency;
    existing.dispatchReserved = false;
    existing.status = "pending";
    existing.attempts = 0;
    existing.error = null;
    existing.startedAt = null;
    existing.completedAt = null;
    existing.dryRun = input.dryRun || false;
    existing.suppressNotifications = input.suppressNotifications || false;
    // Clear any previously-prepared OpenAI/batch state so reruns don't reuse stale payloads.
    existing.openaiRequest = null;
    existing.openaiRequestRawMessages = null;
    existing.openaiRequestPreparedAt = null;
    existing.calculationContextSnapshot = null;
    existing.batch = {
      openaiBatchId: null,
      inputFileId: null,
      outputFileId: null,
      errorFileId: null,
      submittedAt: null,
      completedAt: null,
    };
    existing.ledgerEntryId = null;
    existing.ledgerCompletionTracking = true;
    existing.ledgerCompletionReconciledAt = null;
    // Persist/refresh decision link if provided
    if (input.decisionId) {
      existing.decisionId = input.decisionId;
    }
    existing.updatedBy = clerkUserId;
    await existing.save();
    return existing;
  }

  const job = new this({
    processingRunId: input.processingRunId || null,
    purpose: input.purpose || "standard",
    replacementId: input.replacementId || null,
    simulationMode: input.simulationMode,
    simulationConcurrency: input.simulationConcurrency,
    dispatchReserved: false,
    classroomId: input.classroomId,
    challengeId: input.challengeId,
    decisionId: input.decisionId || null,
    userId: input.userId,
    status: "pending",
    attempts: 0,
    error: null,
    startedAt: null,
    completedAt: null,
    dryRun: input.dryRun || false,
    suppressNotifications: input.suppressNotifications || false,
    ledgerCompletionTracking: true,
    ledgerCompletionReconciledAt: null,
    organization: organizationId,
    createdBy: clerkUserId,
    updatedBy: clerkUserId,
  });

  await job.save();
  return job;
};

/**
 * Get jobs for a challenge
 * @param {string} challengeId - Challenge ID
 * @returns {Promise<Array>} Array of jobs
 */
simulationJobSchema.statics.getJobsByScenario = async function (challengeId) {
  return await this.find({ challengeId })
    .populate("userId", "_id firstName lastName")
    .sort({ userId: 1 });
};

/**
 * Get pending jobs (for worker processing)
 * @param {number} limit - Maximum number of jobs to return
 * @returns {Promise<Array>} Array of pending jobs
 */
simulationJobSchema.statics.getPendingJobs = async function (limit = 10) {
  return await this.find({ status: "pending" })
    .sort({ createdDate: 1 })
    .limit(limit);
};

/**
 * Get job by ID
 * @param {string} jobId - Job ID
 * @returns {Promise<Object|null>} Job or null
 */
simulationJobSchema.statics.getJobById = async function (jobId) {
  return await this.findById(jobId);
};

// Instance methods

/**
 * Mark job as running
 * @returns {Promise<Object>} Updated job
 */
simulationJobSchema.methods.markRunning = async function () {
  this.status = "running";
  this.startedAt = new Date();
  this.attempts += 1;
  this.history.push({ action: "processing_started", actor: this.updatedBy });
  await this.save();
  return this;
};

/**
 * Mark job as completed
 * @returns {Promise<Object>} Updated job
 */
simulationJobSchema.methods.markCompleted = async function () {
  this.status = "completed";
  this.completedAt = new Date();
  this.error = null;
  this.history.push({ action: "processing_completed", actor: this.updatedBy });
  await this.save();
  return this;
};

/**
 * Mark job as failed
 * @param {string} errorMessage - Error message
 * @returns {Promise<Object>} Updated job
 */
simulationJobSchema.methods.markFailed = async function (errorMessage) {
  this.status = "failed";
  this.completedAt = new Date();
  this.error = errorMessage;
  this.history.push({
    action: "processing_failed",
    actor: this.updatedBy,
    details: { error: errorMessage },
  });
  await this.save();
  return this;
};

/**
 * Mark a job as cancelled so an active worker can cooperatively stop before
 * persisting results.
 */
simulationJobSchema.methods.markCancelled = async function (reason) {
  this.status = "cancelled";
  this.completedAt = new Date();
  this.error = reason || "Cancelled by instructor";
  await this.save();
  return this;
};

/**
 * Reset job for retry
 * @returns {Promise<Object>} Updated job
 */
simulationJobSchema.methods.reset = async function (options = {}) {
  this.status = "pending";
  this.startedAt = null;
  this.completedAt = null;
  this.error = null;
  // Clear prepared/batch/ledger state so retries start clean.
  this.openaiRequest = null;
  this.openaiRequestRawMessages = null;
  this.openaiRequestPreparedAt = null;
  this.calculationContextSnapshot = null;
  this.ledgerCompletionTracking = true;
  this.ledgerCompletionReconciledAt = null;
  this.batch = {
    openaiBatchId: null,
    inputFileId: null,
    outputFileId: null,
    errorFileId: null,
    submittedAt: null,
    completedAt: null,
  };
  if (!options.preserveLedgerEntry) this.ledgerEntryId = null;
  this.history.push({
    action: options.action || "retry_queued",
    actor: options.actor || this.updatedBy,
  });
  await this.save();
  return this;
};

const SimulationJob = mongoose.model("SimulationJob", simulationJobSchema);

module.exports = SimulationJob;
