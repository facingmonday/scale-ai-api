const router = require("express").Router();
const {
  requireAuth,
  requireMemberAuth,
  checkRole,
} = require("../../middleware/auth");
const controller = require("./studentActivity.controller");
const challenges = require("./challengeActivity.controller");

router.get(
  "/admin/students/:studentId/challenge-activity",
  requireAuth(),
  checkRole("org:admin"),
  challenges.get,
);
router.get(
  "/admin/students/:studentId/challenge-activity/:challengeId",
  requireAuth(),
  checkRole("org:admin"),
  challenges.get,
);
router.post(
  "/student/challenges/:challengeId/view",
  requireMemberAuth(),
  challenges.view,
);
router.delete(
  "/admin/decisions/student/:studentId",
  requireAuth(),
  checkRole("org:admin"),
  challenges.reset,
);

/**
 * @openapi
 * /v1/student/submissions:
 *   get:
 *     summary: Read the current student’s saved answers and receipt references for published challenges
 *     tags: [Student Activity]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: classroomId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Classroom-scoped results }
 *       403: { description: Classroom access required }
 * /v1/admin/students/{studentId}/submissions/{challengeId}:
 *   get:
 *     summary: Read classroom submission evidence including lifecycle and grade history
 *     tags: [Student Activity]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: studentId, required: true, schema: { type: string } }
 *       - { in: path, name: challengeId, required: true, schema: { type: string } }
 *       - { in: query, name: classroomId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Classroom-scoped results }
 *       403: { description: Classroom access required }
 */
router.get(
  "/student/submissions",
  requireMemberAuth(),
  require("./submissions").mySubmissions,
);
router.get(
  "/admin/students/:studentId/submissions/:challengeId",
  requireAuth(),
  checkRole("org:admin"),
  require("./submissions").teacherHistory,
);
router.get(
  "/student/activity",
  requireMemberAuth(),
  controller.getStudentActivity,
);
router.get(
  "/admin/students/:studentId/activity",
  requireAuth(),
  checkRole("org:admin"),
  controller.getTeacherActivity,
);

module.exports = router;
