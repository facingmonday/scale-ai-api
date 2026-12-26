const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");
const { getDefaultFreeTeacherLimits } = require("./planCatalog");
const { makeLicensingError } = require("./licensing.errors");

// One balance per organization. Only new classrooms reserve a slot. Existing
// rooms have no allocationManaged flag and never change this balance.
const schema = new mongoose.Schema({
  included: { type: Number, required: true },
  extra: { type: Number, default: 0 },
  reserved: { type: Number, default: 0 },
  used: { type: Number, default: 0 },
  grants: [
    {
      _id: false,
      id: String,
      quantity: Number,
      reason: String,
      actor: String,
      date: Date,
    },
  ],
}).add(baseSchema);

function summary(balance) {
  const {
    included = getDefaultFreeTeacherLimits().classroomLimit,
    extra = 0,
    used = 0,
    reserved = 0,
  } = balance || {};
  const limit = included + extra;
  const available = Math.max(0, limit - used - reserved);
  return {
    limit,
    used,
    reserved,
    available,
    allowed: available > 0,
    reason: available
      ? "free_teacher_workspace"
      : "free_classroom_limit_reached",
  };
}

schema.statics.capacity = async function (organization) {
  return summary(
    await this.findOne({ _id: organization, organization }).lean(),
  );
};

schema.statics.initialize = async function (organization, actor) {
  const scope = { _id: organization, organization };
  try {
    await this.updateOne(
      scope,
      {
        $setOnInsert: {
          included: getDefaultFreeTeacherLimits().classroomLimit,
          createdBy: actor,
          updatedBy: actor,
          createdDate: new Date(),
          updatedDate: new Date(),
        },
      },
      { upsert: true, timestamps: false },
    );
  } catch (err) {
    // A concurrent first reservation may have created this same balance.
    if (err.code !== 11000 || !(await this.exists(scope))) throw err;
  }
};

// Called in the same transaction as the classroom or challenge write.
schema.statics.change = async function (organization, action, actor, session) {
  const reserve = action === "reserve";
  const filter = reserve
    ? {
        $expr: {
          $lt: [
            { $add: ["$used", "$reserved"] },
            { $add: ["$included", "$extra"] },
          ],
        },
      }
    : { reserved: { $gt: 0 } };
  const result = await this.updateOne(
    { _id: organization, organization, ...filter },
    {
      $inc: { reserved: reserve ? 1 : -1, used: action === "use" ? 1 : 0 },
      $set: { updatedBy: actor },
    },
    { session },
  );
  if (!result.matchedCount) {
    if (reserve)
      throw makeLicensingError(
        "No classrooms available. Contact SCALE to add classrooms.",
        402,
        "CLASSROOM_LIMIT_REACHED",
      );
    throw new Error("Classroom reservation missing");
  }
};

schema.statics.applyGrant = async function (organization, grant, actor) {
  const { id, quantity, reason } = grant;
  if (
    typeof id !== "string" ||
    !id.trim() ||
    !Number.isSafeInteger(quantity) ||
    quantity <= 0 ||
    typeof reason !== "string" ||
    !reason.trim()
  ) {
    console.warn("Invalid classroom grant", String(organization));
    return;
  }
  await this.initialize(organization, actor);
  const result = await this.updateOne(
    { _id: organization, organization, "grants.id": { $ne: id } },
    {
      $inc: { extra: quantity },
      $push: { grants: { id, quantity, reason, actor, date: new Date() } },
      $set: { updatedBy: actor },
    },
  );
  if (
    !result.matchedCount &&
    !(await this.exists({
      _id: organization,
      organization,
      grants: { $elemMatch: { id, quantity } },
    }))
  ) {
    console.warn("Conflicting classroom grant", String(organization), id);
  }
};

module.exports = mongoose.model("ClassroomAllowance", schema);
