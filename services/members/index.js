const router = require("express").Router();
const { requireAuth, checkRole } = require("../../middleware/auth");
const controller = require("./members.controller");
// Teacher access to a student is always through a specific classroom.
router.get(
  "/:id",
  requireAuth(),
  checkRole("org:admin"),
  controller.getMemberById,
);
module.exports = router;
