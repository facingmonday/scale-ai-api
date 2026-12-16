const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");
const { sharedProfile } = require("../classroomTemplate/economics");
const LedgerEntry = require("../ledger/ledger.model");
const { v4: uuidv4 } = require("uuid");

/**
 * @openapi
 * components:
 *   schemas:
 *     Profile:
 *       type: object
 *       required:
 *         - classroomId
 *         - userId
 *         - studentId
 *         - shopName
 *         - storeDescription
 *       properties:
 *         _id:
 *           type: string
 *         classroomId:
 *           type: string
 *         userId:
 *           type: string
 *         studentId:
 *           type: string
 *         shopName:
 *           type: string
 *         storeDescription:
 *           type: string
 *         imageUrl:
 *           type: string
 */
const storeSchema = new mongoose.Schema({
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
  studentId: {
    type: String,
    required: true,
  },
  shopName: {
    type: String,
    required: true,
  },
  storeDescription: {
    type: String,
    required: true,
  },
  imageUrl: {
    type: String,
    required: false,
  },
}).add(baseSchema);

storeSchema.index({ classroomId: 1, userId: 1 }, { unique: true });
storeSchema.index({ classroomId: 1 });
storeSchema.index({ userId: 1 });
storeSchema.index({ organization: 1, classroomId: 1 });
storeSchema.statics.seedInitialLedgerEntry = async function (
  profileId,
  classroomId,
  userId,
  organizationId,
  clerkUserId,
  classroom,
) {
  const existingInitial = await LedgerEntry.findOne({
    organization: organizationId,
    classroomId,
    userId,
    challengeId: null,
  }).select("_id");

  if (existingInitial) {
    return;
  }

  const MetricDefinition = require("../metricDefinition/metricDefinition.model");
  const metricDefs = await MetricDefinition.find({
    organization: organizationId,
    classroomId,
    isActive: true,
  }).lean();

  const metrics = LedgerEntry.buildInitialMetrics(metricDefs, classroom);
  if (
    !Number.isFinite(metrics.cashBefore) ||
    !Number.isFinite(metrics.cashAfter)
  ) {
    throw new Error("Classroom opening cash metrics are missing");
  }

  await LedgerEntry.createLedgerEntry(
    {
      profileId,
      classroomId,
      challengeId: null,
      decisionId: null,
      userId,
      metrics,
      randomEvent: null,
      summary:
        "Week 0: Store opened with the shared classroom starting capital.",
      aiMetadata: {
        model: "system_seed",
        runId: uuidv4(),
        generatedAt: new Date(),
      },
      calculationContext: {
        profileVariables: sharedProfile(classroom),
        challengeVariables: {},
        decisionVariables: {},
        outcomeVariables: {},
        priorMetrics: {},
        prompt: null,
      },
    },
    organizationId,
    clerkUserId,
  );
};

storeSchema.statics.getStoreByUser = function (classroomId, userId) {
  return this.findOne({ classroomId, userId }).lean();
};

storeSchema.statics.storeExists = async function (classroomId, userId) {
  const count = await this.countDocuments({ classroomId, userId });
  return count > 0;
};

/**
 * Get profile data formatted for AI simulation
 * @param {string} classroomId - Class ID
 * @param {string} userId - Member ID
 * @returns {Promise<Object|null>} Normalized profile data for AI or null
 */
storeSchema.statics.getStoreForSimulation = async function (
  classroomId,
  userId,
) {
  const profile = await this.getStoreByUser(classroomId, userId);

  if (!profile) {
    return null;
  }

  const classroom = await require("../classroom/classroom.model")
    .findOne({ _id: classroomId, organization: profile.organization })
    .lean();
  if (!classroom) throw new Error("Classroom not found");
  return { profileId: String(profile._id), ...sharedProfile(classroom) };
};

storeSchema.statics.getStoresByClass = function (classroomId) {
  return this.find({ classroomId }).lean();
};

storeSchema.statics.updateStore = async function (
  classroomId,
  userId,
  storeData,
  organizationId,
  clerkUserId,
) {
  const scope = { classroomId, userId, organization: organizationId };
  const previous = await this.findOne(scope);
  const fields = {};
  for (const key of ["studentId", "shopName", "storeDescription", "imageUrl"]) {
    if (storeData[key] !== undefined)
      fields[key] = storeData[key]?.trim() || null;
  }
  const candidate = previous || new this({ ...scope, createdBy: clerkUserId });
  candidate.set({ ...fields, updatedBy: clerkUserId });
  await candidate.validate();
  const classroom = await require("../classroom/classroom.model")
    .findOneAndUpdate(
      {
        _id: classroomId,
        organization: organizationId,
        restoringTemplate: { $ne: true },
      },
      { $set: { economicsLocked: true } },
      { new: true },
    )
    .lean();
  if (!classroom) throw new Error("Classroom unavailable");
  const profile = await this.findOneAndUpdate(
    scope,
    {
      $set: { ...fields, updatedBy: clerkUserId },
      $setOnInsert: { createdBy: clerkUserId },
    },
    { upsert: true, new: true, runValidators: true },
  );
  try {
    await this.seedInitialLedgerEntry(
      profile._id,
      classroomId,
      userId,
      organizationId,
      clerkUserId,
      classroom,
    );
  } catch (error) {
    if (!(await LedgerEntry.exists({ ...scope, challengeId: null })))
      throw error;
  }
  return profile.toObject();
};
storeSchema.statics.createStore = storeSchema.statics.updateStore;

storeSchema.methods.canModify = function () {
  return true;
};

const Profile = mongoose.model("Profile", storeSchema);

module.exports = Profile;
