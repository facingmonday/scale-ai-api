const { AsyncLocalStorage } = require("node:async_hooks");
const mongoose = require("mongoose");
const { getAuth } = require("@clerk/express");

// Only the authenticated request middleware can establish a support context.
// This carries the real actor through existing classroom services without
// inventing an instructor enrollment or changing their Clerk organization.
const support = new AsyncLocalStorage();
const eventSchema = new mongoose.Schema({
  actor: { type: String, required: true },
  organization: { type: mongoose.Schema.Types.ObjectId, ref: "Organization" },
  classroomId: { type: mongoose.Schema.Types.ObjectId, ref: "Classroom" },
  action: String,
  target: String,
  status: Number,
  at: { type: Date, default: Date.now },
});
eventSchema.index({ at: -1 });
const Event = mongoose.model("PlatformEvent", eventSchema);

function listed(id) {
  return (
    !!id &&
    (process.env.SCALE_PLATFORM_ADMIN_USER_IDS || "")
      .split(",")
      .map((value) => value.trim())
      .includes(id)
  );
}
function canAdmin(req) {
  if (!listed(req.clerkUser?.id)) return false;
  const auth = getAuth(req);
  const age = auth?.sessionClaims?.fva?.[1];
  return (
    listed(auth?.userId) &&
    auth.userId === req.clerkUser?.id &&
    auth.tokenType === "session_token" &&
    !auth.sessionClaims?.act &&
    Number.isInteger(age) &&
    age >= 0 &&
    !!req.clerkUser.twoFactorEnabled &&
    !req.clerkUser.banned &&
    !req.clerkUser.locked
  );
}
function supporting(actor, orgId, classroomId) {
  const context = support.getStore();
  if (
    !context ||
    context.actor !== actor ||
    String(orgId) !== context.organization
  )
    return false;
  if (classroomId) context.setRoom(classroomId);
  return true;
}
async function runAdmin(req, res, next) {
  if (!canAdmin(req))
    return res
      .status(403)
      .json({
        error:
          "Platform access requires an authorized account signed in with MFA.",
      });
  req.platform = true;
  res.set("Cache-Control", "private, no-store");
  const actor = req.clerkUser.id;
  const organization = req.organization?._id;
  try {
    // Store the request before executing it. Never store tokens, request
    // bodies, query strings, grades or email addresses here.
    const event = await Event.create({
      actor,
      organization,
      action: req.method + " " + req.originalUrl.split("?")[0],
      classroomId: req.activeClassroom?._id,
    });
    req.auditEvent = event;
    const complete = () => {
      Event.updateOne(
        { _id: event._id },
        {
          $set: {
            organization: req.auditOrganization || organization,
            classroomId: req.auditClassroom || req.activeClassroom?._id,
            target: req.auditTarget,
            status: res.writableFinished ? res.statusCode : 499,
          },
        },
      ).catch(() =>
        console.error("Could not finish platform audit event", event._id),
      );
    };
    res.once("close", complete);
    support.run(
      {
        actor,
        organization: String(organization || ""),
        setRoom(id) {
          req.auditClassroom = id;
        },
      },
      next,
    );
  } catch {
    res.status(503).json({ error: "Administrative audit unavailable." });
  }
}
module.exports = { Event, listed, canAdmin, supporting, runAdmin };
