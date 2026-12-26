const { DateTime } = require("luxon");
const { makeLicensingError: error } = require("../licensing/licensing.errors");

function zone(room) {
  return room.automationSettings?.timezone || "America/Chicago";
}
function closed(room, now = new Date()) {
  return Boolean(room?.closesAt && new Date(room.closesAt) <= now);
}
function hidden(room, now) {
  return closed(room, now) && room.closedAccess === "none";
}
function missed(room, at, now = new Date()) {
  return (
    closed(room, now) ||
    Boolean(
      at &&
        room.closureHistory?.some(
          ({ closedAt, reopenedAt }) =>
            new Date(at) >= closedAt && new Date(at) < reopenedAt,
        ),
    )
  );
}
function state(room, now = new Date()) {
  const ended = closed(room, now);
  return {
    status: ended ? "closed" : room.closesAt ? "scheduled" : "open",
    closesAt: room.closesAt || null,
    closedAccess: room.closedAccess || "read_only",
    timezone: zone(room),
    enrollmentDays: room.enrollmentDays || 14,
    enrollmentEndsAt: room.enrollmentEndsAt || null,
    firstChallengeOpenedAt: room.firstChallengeOpenedAt || null,
    allocation: !room.allocationManaged
      ? "grandfathered"
      : room.firstChallengeOpenedAt
        ? "used"
        : "reserved",
    revision: room.lifecycleRevision || 0,
  };
}
function parseCutoff(date, time, timezone, now) {
  const local = date + "T" + (time || "00:00");
  const dt = DateTime.fromISO(local, { zone: timezone });
  if (
    !dt.isValid ||
    dt.toFormat("yyyy-MM-dd'T'HH:mm") !== local ||
    dt.getPossibleOffsets().length > 1
  )
    throw error(
      "Choose a valid, unambiguous local date and time.",
      400,
      "INVALID_CUTOFF",
    );
  const instant = (time ? dt : dt.plus({ days: 1 }).startOf("day")).toJSDate();
  if (instant <= now)
    throw error("Choose a future closing time.", 400, "INVALID_CUTOFF");
  return instant;
}

function deadline(room, challenge) {
  const due = challenge.submissionDeadlineAt || challenge.closeSubmissionsAt;
  return room?.closesAt && (!due || new Date(room.closesAt) < new Date(due))
    ? room.closesAt
    : due;
}

function warnSchedule(room, schedule, confirmed) {
  if (!room?.closesAt) return;
  const cutoff = new Date(room.closesAt);
  if (confirmed === cutoff.toISOString()) return;
  const affected = [];
  if (schedule.publishAt && new Date(schedule.publishAt) >= cutoff)
    affected.push("opening");
  if (
    new Date(schedule.submissionDeadlineAt) > cutoff ||
    new Date(schedule.closeSubmissionsAt) > cutoff
  )
    affected.push("submissions");
  if (schedule.sendAt && new Date(schedule.sendAt) >= cutoff)
    affected.push("reminder");
  if (affected.length) {
    const display = DateTime.fromJSDate(cutoff, { zone: zone(room) }).toFormat(
      "MMM d yyyy, h:mm a ZZZZ",
    );
    throw error(
      "This class closes " +
        display +
        ". Affected events (" +
        affected.join(", ") +
        ") may be shortened or skipped.",
      409,
      "SCHEDULE_CONFLICT",
      { cutoff: cutoff.toISOString() },
    );
  }
}

async function conflicts(room, at) {
  const scope = { classroomId: room._id, organization: room.organization };
  const challenges = await require("../challenge/challenge.model")
    .find({ ...scope, isClosed: false })
    .select(
      "title publishAt isPublished submissionDeadlineAt closeSubmissionsAt isLockedForStudents",
    )
    .lean();
  const runs = await require("../challenge/challengeEmail.model")
    .find({
      organization: room.organization,
      challengeId: { $in: challenges.map((c) => c._id) },
      sendAt: { $gte: at },
      status: { $in: ["scheduled", "pending", "dispatching", "failed"] },
    })
    .select("challengeId sendAt")
    .lean();
  const items = [];
  for (const c of challenges) {
    if (!c.isPublished && c.publishAt >= at) items.push(c.title + " — opening");
    if (
      !c.isLockedForStudents &&
      (c.submissionDeadlineAt > at ||
        c.closeSubmissionsAt > at ||
        (c.isPublished && !c.submissionDeadlineAt && !c.closeSubmissionsAt))
    )
      items.push(c.title + " — submissions");
    for (const run of runs.filter(
      (r) => String(r.challengeId) === String(c._id),
    ))
      items.push(
        c.title +
          " — reminder " +
          DateTime.fromJSDate(run.sendAt, { zone: zone(room) }).toFormat(
            "MMM d, h:mm a",
          ),
      );
  }
  return items;
}

async function change(room, input, actor, now = new Date()) {
  const { action, access, enrollmentDays } = input;
  const ended = closed(room, now);
  const set = { updatedBy: actor };
  const changes = { $set: set, $inc: { lifecycleRevision: 1 } };
  if (
    input.revision !== undefined &&
    input.revision !== (room.lifecycleRevision || 0)
  )
    throw error(
      "This classroom changed. Refresh and try again.",
      409,
      "STALE_CLASSROOM",
    );
  if (access !== undefined) {
    if (!["read_only", "none"].includes(access))
      throw error("Choose a valid access option.", 400, "INVALID_ACCESS");
    set.closedAccess = access;
  }
  if (action === "reopen" && ended) {
    changes.$push = {
      closureHistory: { closedAt: room.closesAt, reopenedAt: now },
    };
    set.closesAt = null;
  } else if (action === "cancel" && !ended && room.closesAt) {
    set.closesAt = null;
  } else if (["schedule", "close"].includes(action) && !ended) {
    set.closesAt =
      action === "close"
        ? now
        : parseCutoff(input.date, input.time, zone(room), now);
    if (input.confirm !== true) {
      const items = await conflicts(room, set.closesAt);
      if (items.length)
        throw error(
          "The closing time affects scheduled work.",
          409,
          "CLOSURE_CONFLICT",
          { items },
        );
    }
  } else if (action === "enrollment" && !room.firstChallengeOpenedAt) {
    if (
      !Number.isInteger(enrollmentDays) ||
      enrollmentDays < 1 ||
      enrollmentDays > 30
    )
      throw error("Choose 1 to 30 enrollment days.", 400, "INVALID_DAYS");
    set.enrollmentDays = enrollmentDays;
  } else if (action !== "access" || !access) {
    throw error(
      "This action is unavailable. Refresh the classroom.",
      409,
      "INVALID_TRANSITION",
    );
  }

  const updated = await room.constructor.findOneAndUpdate(
    {
      _id: room._id,
      organization: room.organization,
      lifecycleRevision: room.lifecycleRevision || { $in: [null, 0] },
      ...(action === "enrollment" ? { firstChallengeOpenedAt: null } : {}),
    },
    changes,
    { new: true, runValidators: true },
  );
  if (!updated)
    throw error(
      "This classroom changed. Refresh and try again.",
      409,
      "STALE_CLASSROOM",
    );
  return state(updated, now);
}

// Save the first real opening with the challenge. A failed publish rolls back
// the allowance and the enrollment clock. Never derive usage from active rooms.
async function publish(challenge, actor, now, session) {
  const Classroom = require("./classroom.model");
  const scope = {
    _id: challenge.classroomId,
    organization: challenge.organization,
  };
  const room = await Classroom.findOne(scope)
    .select("+closureHistory")
    .session(session);
  if (!room) throw error("Classroom not found", 404, "CLASSROOM_NOT_FOUND");
  if (missed(room, challenge.publishAt, now))
    throw error(
      "The class is closed or this opening was missed. Reschedule it.",
      409,
      "OPENING_SKIPPED",
    );
  if (challenge.week === 0) return;
  if (!DateTime.now().setZone(zone(room)).isValid)
    throw error(
      "Set a valid classroom time zone before publishing.",
      400,
      "INVALID_TIMEZONE",
    );
  const set = {};
  if (!room.firstChallengeOpenedAt) {
    set.firstChallengeOpenedAt = now;
    set.enrollmentEndsAt = DateTime.fromJSDate(now, { zone: zone(room) })
      .plus({ days: room.enrollmentDays })
      .toJSDate();
    if (room.allocationManaged)
      await require("../licensing/classroomAllowance.model").change(
        room.organization,
        "use",
        actor,
        session,
      );
  }
  // Serialize publication with manual closure and schedule edits.
  await Classroom.updateOne(
    scope,
    { $set: set, $inc: { lifecycleRevision: 1 } },
    { session },
  );
}

module.exports = {
  zone,
  closed,
  hidden,
  missed,
  state,
  parseCutoff,
  deadline,
  warnSchedule,
  conflicts,
  change,
  publish,
};
