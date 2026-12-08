const router = require("express").Router();
const { requireAuth, requireMemberAuth, checkRole } = require("../../middleware/auth");
const controller = require("./studentActivity.controller");
const challenges = require("./challengeActivity.controller");

router.get("/admin/students/:studentId/challenge-activity", requireAuth(), checkRole("org:admin"), challenges.get);
router.get("/admin/students/:studentId/challenge-activity/:challengeId", requireAuth(), checkRole("org:admin"), challenges.get);
router.post("/student/challenges/:challengeId/view", requireMemberAuth(), challenges.view);
router.delete("/admin/decisions/student/:studentId", requireAuth(), checkRole("org:admin"), challenges.reset);

router.get("/student/activity", requireMemberAuth(), controller.getStudentActivity);
router.get("/admin/students/:studentId/activity", requireAuth(), checkRole("org:admin"), controller.getTeacherActivity);

module.exports = router;
