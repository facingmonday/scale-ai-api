/**
 * Classroom Service Routes
 *
 * Provides endpoints for managing classrooms (courses).
 * Admin routes require org:admin role.
 * Mounted at: /v1/admin/class
 */
const express = require("express");
const controller = require("./classroom.controller");
const attentionController = require("./classroomAttention.controller");
const calendarController = require("./classroomCalendar.controller");
const router = express.Router();

const { requireAuth, checkRole } = require("../../middleware/auth");

/**
 * @openapi
 * /v1/admin/class/{classroomId}/semester-setup:
 *   get:
 *     summary: Check current semester readiness and progress
 *     tags: [Classroom]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: classroomId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Classroom-scoped results }
 *       403: { description: Classroom access required }
 *   post:
 *     summary: Record invitation link copy and refresh setup
 *     tags: [Classroom]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: classroomId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Classroom-scoped results }
 *       403: { description: Classroom access required }
 */
router.route("/:classroomId/semester-setup")
 .get(requireAuth(),checkRole("org:admin"),require("./semesterSetup").handle)
 .post(requireAuth(),checkRole("org:admin"),require("./semesterSetup").handle);

// Admin routes - require org:admin role
// These will be mounted at /v1/admin/class when registered

/**
 * @openapi
 * /v1/admin/class:
 *   post:
 *     summary: Create classroom
 *     description: Invited teachers can create unlimited classrooms without using student seats.
 *     tags:
 *       - Classrooms
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - name
 *             properties:
 *               name:
 *                 type: string
 *     responses:
 *       201:
 *         description: Classroom created successfully.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Classroom'
 *       403:
 *         description: Invited teacher access is required for this organization.
 *   get:
 *     summary: Get all classrooms
 *     description: Get a list of all classrooms in the organization.
 *     tags:
 *       - Classrooms
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: List of classrooms.
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Classroom'
 */
const staff = require("../platform/staff");
router.get("/:classroomId/teachers",requireAuth(),checkRole("org:admin"),staff.handle(staff.listStaff));
router.route("/:classroomId/teachers/:teacherId")
  .put(requireAuth(),checkRole("org:admin"),staff.handle(staff.changeStaff))
  .delete(requireAuth(),checkRole("org:admin"),staff.handle(staff.changeStaff));

router.post("/", requireAuth(), checkRole("org:admin"), controller.createClass);

/**
 * @openapi
 * /v1/admin/class/{classroomId}/lifecycle:
 *   parameters:
 *     - { in: path, name: classroomId, required: true, schema: { type: string } }
 *   get:
 *     summary: Get classroom status, learner access, enrollment deadline and revision
 *     tags: [Classrooms]
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: Current classroom settings with dates in UTC and the classroom time zone }
 *       403: { description: Classroom management permission required }
 *   put:
 *     summary: Manage closure and enrollment for one classroom
 *     tags: [Classrooms]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [action]
 *             properties:
 *               action: { type: string, enum: [schedule, cancel, close, reopen, access, enrollment] }
 *               revision: { type: integer, description: Revision from the last read }
 *               date: { type: string, format: date, description: Closing date in the classroom time zone }
 *               time: { type: string, description: Optional 24-hour local time. Omit to include the whole day. }
 *               access: { type: string, enum: [read_only, none] }
 *               enrollmentDays: { type: integer, minimum: 1, maximum: 30, default: 14 }
 *               confirm: { type: boolean, description: Confirm conflicts after reviewing affected activities }
 *     responses:
 *       200: { description: Updated classroom settings }
 *       400: { description: Invalid closing time or settings }
 *       403: { description: Classroom management permission required }
 *       409: { description: Schedule conflict, invalid transition or stale revision }
 */
router.route("/:classroomId/lifecycle")
  .get(requireAuth(), checkRole("org:admin"), controller.lifecycle)
  .put(requireAuth(), checkRole("org:admin"), controller.lifecycle);

// Admin maintenance utilities
/**
 * @openapi
 * /v1/admin/class/{classroomId}/variables:
 *   delete:
 *     summary: Delete classroom variables
 *     description: Delete variables defined in the classroom. Requires org:admin role.
 *     tags:
 *       - Classrooms
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Variables deleted.
 */
router.delete(
  "/:classroomId/variables",
  requireAuth(),
  checkRole("org:admin"),
  controller.deleteClassroomVariables
);

/**
 * @openapi
 * /v1/admin/class/{classroomId}/restore-template:
 *   post:
 *     summary: Restore template definitions
 *     description: Reset variables in the classroom to match global template. Requires org:admin role.
 *     tags:
 *       - Classrooms
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Classroom variables restored.
 */
router.post(
  "/:classroomId/restore-template",
  requireAuth(),
  checkRole("org:admin"),
  controller.restoreClassroomTemplate
);

/**
 * @openapi
 * /v1/admin/class/{classroomId}/dashboard:
 *   get:
 *     summary: Get instructor dashboard
 *     description: Fetch dashboard statistics and lists for classroom management. Requires org:admin role.
 *     tags:
 *       - Classrooms
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Dashboard statistics.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/InstructorDashboard'
 */
router.get(
  "/:classroomId/dashboard",
  requireAuth(),
  checkRole("org:admin"),
  controller.getClassDashboard
);

/**
 * @openapi
 * /v1/admin/class/{classroomId}/attention:
 *   get:
 *     summary: List students needing teacher attention
 *     description: Reports repeated missed submissions, incomplete profiles, and inactive seats for current students. Requires org:admin and classroom access.
 *     tags: [Classrooms]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Student attention report with category counts and suggested actions.
 */
router.get(
  "/:classroomId/attention",
  requireAuth(),
  checkRole("org:admin"),
  attentionController.getClassroomAttention,
);

/**
 * @openapi
 * /v1/admin/class/{classroomId}/completion:
 *   get:
 *     summary: Count completed, missed and outstanding challenges for the current classroom roster
 *     parameters:
 *       - { in: path, name: classroomId, required: true, schema: { type: string } }
 *       - { in: query, name: details, schema: { type: boolean }, description: Include student names and statuses in challenge order }
 *     responses:
 *       200:
 *         description: Classroom totals and per-student and per-challenge counts.
 */
router.get("/:classroomId/completion", requireAuth(), checkRole("org:admin"), require("./classroomCompletion").getCompletion);

/**
 * @openapi
 * /v1/admin/class/{classroomId}/calendar-reminders:
 *   get:
 *     summary: Get scheduled reminders for the classroom calendar
 *     tags: [Classrooms]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Pending scheduled reminders, scoped to this classroom.
 */
router.get(
  "/:classroomId/calendar-reminders",
  requireAuth(),
  checkRole("org:admin"),
  calendarController.getCalendarReminders,
);

/**
 * @openapi
 * /v1/admin/classrooms/{classroomId}/preflight:
 *   get:
 *     summary: Check classroom readiness
 *     description: Validate whether a challenge can be previewed, processed, or rerun. Requires org:admin role.
 *     tags: [Classrooms]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema: { type: string }
 *       - name: challengeId
 *         in: query
 *         schema: { type: string }
 *       - name: operation
 *         in: query
 *         schema:
 *           type: string
 *           enum: [preview, process, rerun]
 *     responses:
 *       200:
 *         description: Classroom readiness report.
 */
router.get(
  "/:classroomId/preflight",
  requireAuth(),
  checkRole("org:admin"),
  controller.getClassroomPreflight,
);

/**
 * @openapi
 * /v1/admin/class/student/{classroomId}/dashboard:
 *   get:
 *     summary: Get student view dashboard (Instructor context)
 *     description: Get dashboard statistics in student format. Requires org:admin role.
 *     tags:
 *       - Classrooms
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Student dashboard view statistics.
 */
router.get(
  "student/:classroomId/dashboard",
  requireAuth(),
  checkRole("org:admin"),
  controller.getStudentDashboard
);

/**
 * @openapi
 * /v1/admin/class/{classroomId}/invite:
 *   post:
 *     summary: Invite student
 *     description: Invite student by email to classroom. Requires org:admin role.
 *     tags:
 *       - Classrooms
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *             properties:
 *               email:
 *                 type: string
 *     responses:
 *       200:
 *         description: Student invited.
 */
router.post(
  "/:classroomId/invite",
  requireAuth(),
  checkRole("org:admin"),
  controller.inviteStudent
);

/**
 * @openapi
 * /v1/admin/class/{classroomId}:
 *   put:
 *     summary: Update classroom
 *     description: Update classroom settings. Requires org:admin role.
 *     tags:
 *       - Classrooms
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name:
 *                 type: string
 *     responses:
 *       200:
 *         description: Classroom updated.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Classroom'
 *   delete:
 *     summary: Delete classroom
 *     description: Delete a classroom. Requires org:admin role.
 *     tags:
 *       - Classrooms
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Classroom deleted.
 */
router.put(
  "/:classroomId",
  requireAuth(),
  checkRole("org:admin"),
  controller.updateClass
);
router.delete(
  "/:classroomId",
  requireAuth(),
  checkRole("org:admin"),
  controller.deleteClass
);

router.get("/", requireAuth(), controller.getAllClassrooms);

module.exports = router;
