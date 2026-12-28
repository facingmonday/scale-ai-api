const router = require("express").Router();
const { isObjectIdOrHexString: valid } = require("mongoose");
const {
  requireAuth,
  requireActiveClassroom,
} = require("../../middleware/auth");
const { handle, fail } = require("../platform/staff");
const { assignedTeacher, present } = require("../files/access");
const File = require("../files/files.model");
const Challenge = require("../challenge/challenge.model");
const Event = require("../job/ledgerCompletionEvent.model");
const Run = require("./run.model");
const settings = require("./settings");
const { schedule, complete } = require("./schedule");

router.use(requireAuth(), requireActiveClassroom(), (req, res, next) => {
  if (!assignedTeacher(req))
    return res.status(403).json({ error: "Assigned teachers only." });
  req.room = {
    organization: req.organization._id,
    classroomId: req.activeClassroom._id,
  };
  next();
});

router.get(
  "/settings",
  handle((req) => settings.read(req.room)),
);
router.patch(
  "/settings",
  handle((req) =>
    settings.save(req.room, "classroom", req.body, req.clerkUser.id),
  ),
);

async function load(req) {
  const challengeId = req.params.id;
  if (!valid(challengeId)) throw fail("Challenge not found.", 404);
  const challenge = await Challenge.findOne({
    _id: challengeId,
    ...req.room,
  }).lean();
  if (!challenge) throw fail("Challenge not found.", 404);
  return challenge;
}

router.get(
  "/:id",
  handle(async (req) => {
    const challenge = await load(req);
    const query = { ...req.room, challengeId: challenge._id };
    const [run, controls, files, queued] = await Promise.all([
      Run.findOne(query).lean(),
      settings.read(req.room),
      File.find({
        ...req.room,
        visibility: "teachers",
        $or: [
          { challengeId: challenge._id, teachingTool: { $in: settings.tools } },
          { teachingChallenges: challenge._id, teachingTool: "resource" },
        ],
      }).lean(),
      Event.exists({ ...query, teachingDue: { $exists: true } }),
    ]);
    const status = {};
    for (const key of settings.tools) {
      status[key] = !controls.effective[key]
        ? "off"
        : queued
          ? "pending"
          : run?.[key]?.status || "idle";
      if (status[key] === "off" && controls.effective[key])
        status[key] = "idle";
    }
    return { complete: complete(challenge), files: files.map(present), status };
  }),
);

router.post(
  "/:id/generate/:tool",
  handle(async (req) => {
    const tool = req.params.tool;
    if (!settings.tools.includes(tool)) throw fail("Unknown teaching tool.");
    const challenge = await load(req);
    await schedule(challenge, { tool, actor: req.clerkUser.id });
    return { accepted: true };
  }),
);

// Private files stay in the same Vault, regardless of how many challenges use them.
router.get(
  "/:id/resources",
  handle(async (req) => {
    const challenge = await load(req);
    return File.find({
      ...req.room,
      visibility: "teachers",
      teachingTool: { $in: [null, "resource"] },
      teachingChallenges: { $ne: challenge._id },
      key: { $type: "string" },
    })
      .select("title name")
      .sort({ title: 1 })
      .lean();
  }),
);

router.post(
  "/:id/resources/:fileId",
  handle(async (req) => {
    const challenge = await load(req);
    if (!valid(req.params.fileId)) throw fail("Choose a private file.");
    const result = await File.updateOne(
      {
        ...req.room,
        _id: req.params.fileId,
        visibility: "teachers",
        key: { $type: "string" },
        teachingTool: { $in: [null, "resource"] },
      },
      {
        $set: { teachingTool: "resource", updatedBy: req.clerkUser.id },
        $addToSet: { teachingChallenges: challenge._id },
      },
    );
    if (!result.matchedCount)
      throw fail("Choose a private file from this classroom.", 404);
    return { attached: true };
  }),
);

router.delete(
  "/:id/resources/:fileId",
  handle(async (req) => {
    const challenge = await load(req);
    if (!valid(req.params.fileId)) throw fail("Choose a private file.");
    const filter = {
      ...req.room,
      _id: req.params.fileId,
      teachingTool: "resource",
    };
    await File.updateOne(filter, {
      $pull: { teachingChallenges: challenge._id },
      $set: { updatedBy: req.clerkUser.id },
    });
    await File.updateOne(
      { ...filter, teachingChallenges: { $size: 0 } },
      { $unset: { teachingTool: 1 } },
    );
    return { attached: false };
  }),
);

module.exports = router;
