const express = require("express");
const {
  requireAuth,
  requireActiveClassroom,
} = require("../../../middleware/auth");
const controller = require("./teacherChat.controller");
const rateLimit = require("express-rate-limit");
const router = express.Router();
router.use(requireAuth(), requireActiveClassroom(), controller.authorize);
router.get("/", controller.history);
router.get("/rounds", controller.rounds);
router.get("/rounds/:challengeId", controller.round);
router.get("/students", controller.students);
router.post(
  "/messages",
  rateLimit({
    windowMs: 60000,
    limit: 20,
    keyGenerator: (req) => String(req.user._id),
    standardHeaders: true,
    legacyHeaders: false,
  }),
  controller.submit,
);
router.get("/runs/:runId", controller.run);
router.get("/runs/:runId/events", controller.events);
router.post("/runs/:runId/cancel", controller.cancel);
module.exports = router;
