const mongoose = require("mongoose");
const baseSchema = require("../../lib/baseSchema");
const { makeReservationError } = require("./licensing.errors");

const { PLAN_KEYS } = require("./planCatalog");

const orgSeatReservationSchema = new mongoose.Schema({
  teacherId: {type:mongoose.Schema.Types.ObjectId,ref:"Member",default:null},
  email: {
    type: String,
    required: true,
    trim: true,
    lowercase: true,
    index: true,
  },
  status: {
    type: String,
    enum: ["reserved", "claimed", "revoked"],
    default: "reserved",
    index: true,
  },
  claimedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Member",
    index: true,
  },
  claimedAt: Date,
  claimedClassroomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Classroom",
    index: true,
  },
}).add(baseSchema);

orgSeatReservationSchema.index(
  { organization: 1, teacherId:1,email: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["reserved", "claimed"] } },
  },
);
orgSeatReservationSchema.index({ organization: 1, status: 1 });

orgSeatReservationSchema.statics.normalizeEmail = function (email) {
  return String(email || "")
    .trim()
    .toLowerCase();
};

orgSeatReservationSchema.statics.findReservedForEmail = function (
  organizationId,
  email,teacherId=null,
) {
  return this.findOne({
    organization: organizationId,teacherId,
    email: this.normalizeEmail(email),
    status: "reserved",
  });
};

orgSeatReservationSchema.statics.listReservations = async function (
  organizationId,teacherId=null,
) {
  return this.find({
    organization: organizationId,teacherId,
    status: { $in: ["reserved", "claimed"] },
  })
    .sort({ status: 1, email: 1 })
    .lean();
};

orgSeatReservationSchema.statics.createReservation = async function ({
  organization,teacherId=null,
  email,
  createdBy,
}) {
  const SeatPool = require("./seatPool.model");
  const normalizedEmail = this.normalizeEmail(email);
  if (!normalizedEmail.includes("@")) {
    throw makeReservationError(
      "A valid email is required.",
      400,
      "INVALID_EMAIL",
    );
  }

  // Reservations and joins must contend on the same pool document. Otherwise
  // an email reservation and an unrelated student can take the last seat.
  return this.db.transaction(async (session) => {
    const pool = await SeatPool.findOneAndUpdate(
      {
        organization: organization._id,teacherId,
        planKey: PLAN_KEYS.ORG_SEATS,
        status: { $in: ["active", "manual"] },
      },
      { $inc: { __v: 1 }, $set: { updatedBy: createdBy } },
      { new: true, session },
    );
    const reservedUnclaimed = await this.countDocuments({
      organization: organization._id,teacherId,
      status: "reserved",
    }).session(session);
    const availability = SeatPool.computeOrgSeatAvailability({
      totalSeats: pool?.totalSeats,
      usedSeats: pool?.usedSeats,
      reservedUnclaimed,
    });
    if (!availability.canReserve) {
      throw makeReservationError(
        availability.totalSeats
          ? "No seats available to reserve."
          : "Purchase organization seats before reserving.",
        409,
        "NO_SEATS_AVAILABLE",
        availability,
      );
    }

    const existing = await this.findOne({
      organization: organization._id,teacherId,
      email: normalizedEmail,
      status: { $in: ["reserved", "claimed"] },
    }).session(session);
    if (existing) {
      throw makeReservationError(
        "This email already has an active seat reservation.",
        409,
        "ALREADY_RESERVED",
        { reservationId: existing._id, status: existing.status },
      );
    }

    const reservation = new this({
      email: normalizedEmail,
      status: "reserved",
      organization: organization._id,teacherId,
      createdBy,
      updatedBy: createdBy,
    });
    return reservation.save({ session });
  });
};

orgSeatReservationSchema.statics.revokeReservation = async function ({
  organization,teacherId=null,
  reservationId,
  updatedBy,
}) {
  const scope = { _id: reservationId, organization: organization._id,teacherId };
  const reservation = await this.findOneAndUpdate(
    { ...scope, status: "reserved" },
    { $set: { status: "revoked", updatedBy } },
    { new: true },
  );
  if (reservation) return reservation;
  if (!(await this.exists(scope)))
    throw makeReservationError("Reservation not found.", 404, "NOT_FOUND");
  throw makeReservationError(
    "Only unclaimed reservations can be revoked.",
    400,
    "INVALID_STATUS",
  );
};

const OrgSeatReservation = mongoose.model(
  "OrgSeatReservation",
  orgSeatReservationSchema,
);

module.exports = OrgSeatReservation;
