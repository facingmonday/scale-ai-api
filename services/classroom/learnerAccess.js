const { isObjectIdOrHexString: valid } = require("mongoose");
const { hidden, closed, state } = require("./lifecycle");

function deny(room, req, res) {
  if (hidden(room) || (closed(room) && !["GET", "HEAD"].includes(req.method))) {
    res
      .status(403)
      .json({ code: "CLASSROOM_CLOSED", error: "This classroom is closed." });
    return true;
  }
  return false;
}

// Resolve the resource named by the route. Never trust a second, client-supplied
// classroom ID when a challenge ID actually determines the resource.
function guard(scope) {
  return async (req, res, next) => {
    try {
      const org = req.organization?._id
        ? { organization: req.organization._id }
        : {};
      const source =
        req.method === "GET" || req.method === "HEAD" ? req.query : req.body;
      let id = source?.classroomId;
      if (scope === "challenge") {
        const challengeId =
          req.params.challengeId || req.params.id || source?.challengeId;
        if (!valid(challengeId))
          return res
            .status(400)
            .json({ error: "A valid challenge ID is required." });
        const challenge = await require("../challenge/challenge.model")
          .findOne({ _id: challengeId, ...org })
          .select("classroomId")
          .lean();
        if (!challenge)
          return res.status(404).json({ error: "Challenge not found" });
        id = challenge.classroomId;
      }
      if (!valid(id))
        return res
          .status(400)
          .json({ error: "A valid classroom ID is required." });
      const room = await require("./classroom.model")
        .findOne({ _id: id, ...org })
        .select("closesAt closedAccess organization")
        .lean();
      if (!room) return res.status(404).json({ error: "Class not found" });
      if (deny(room, req, res)) return;
      const enrolled = await require("../enrollment/enrollment.model").exists({
        classroomId: room._id,
        organization: room.organization,
        userId: req.user._id, role:"member",
        isRemoved: false,
      });
      if (!enrolled)
        return res
          .status(403)
          .json({ error: "You are not enrolled in this class." });
      req.learnerClassroom = room;
      res.set("Cache-Control", "private, no-store");
      next();
    } catch (e) {
      next(e);
    }
  };
}

function list(rooms, canManage) {
  return rooms
    .filter((r) => canManage || !hidden(r))
    .map((r) => ({
      ...(r.toObject ? r.toObject() : r),
      lifecycle: state(r),
    }))
    .sort((a, b) => Number(closed(a)) - Number(closed(b)));
}
async function assertParticipation(classroomId, organization, session) {
  const room = await require("./classroom.model")
    .findOne({ _id: classroomId, organization })
    .select("closesAt")
    .session(session)
    .lean();
  if (closed(room))
    throw Object.assign(new Error("This classroom is closed."), {
      statusCode: 403,
      code: "CLASSROOM_CLOSED",
    });
}
module.exports = { guard, deny, list, assertParticipation };
