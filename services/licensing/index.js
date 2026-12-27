const express = require("express");
const controller = require("./licensing.controller");
const {
  requireAuth,
  requireMemberAuth,
  checkRole,
} = require("../../middleware/auth");

const router = express.Router();

/**
 * @openapi
 * /v1/licensing/plans:
 *   get:
 *     summary: Get licensing subscription plans
 *     description: Retrieve all available licensing plan configurations.
 *     tags:
 *       - Licensing
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: List of available plans.
 */
router.get("/plans", requireAuth(), controller.getPlans);

/**
 * @openapi
 * /v1/licensing/summary:
 *   get:
 *     summary: Get licensing billing summary
 *     description: Retrieve general licensing summary details for active organization.
 *     tags:
 *       - Licensing
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Summary stats object.
 */
router.get("/summary", requireAuth(),controller.poolContext, controller.getSummary);

/**
 * @openapi
 * /v1/licensing/student/access:
 *   get:
 *     summary: Get student access credentials
 *     description: Retrieve licensing access settings for the student user.
 *     tags:
 *       - Licensing
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Access settings data.
 */
router.get("/student/access", requireAuth(), controller.getStudentAccess);
router.get(
  "/student/checkout-status",
  requireMemberAuth(),
  controller.getStudentCheckoutStatus,
);
router.get(
  "/org/checkout-status",
  requireAuth(),
  checkRole("org:admin"),
  controller.getOrgCheckoutStatus,
);

/**
 * @openapi
 * /v1/licensing/student/checkout:
 *   post:
 *     summary: Create student checkout session
 *     description: Creates a checkout for one classroom after checking roster access and existing coverage.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [classroomId]
 *             properties:
 *               classroomId:
 *                 type: string
 *               orgId:
 *                 type: string
 *                 description: Clerk organization from a classroom invitation.
 *               studentId:
 *                 type: string
 *                 description: Optional roster match before enrollment ends. Email reservations still require the matching account email.
 *     tags:
 *       - Licensing
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Session URL metadata.
 *       409:
 *         description: A class pass or prepaid seat is available. Retry joining without checkout.
 */
router.post(
  "/student/checkout",
  requireMemberAuth(),
  controller.createStudentCheckout,
);

/**
 * @openapi
 * /v1/licensing/org/checkout:
 *   post:
 *     summary: Create org seat checkout session
 *     description: Purchase shared or professor seats as an approved teacher or authorized platform administrator.
 *     tags:
 *       - Licensing
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Session URL metadata.
 */
router.post(
  "/org/checkout",
  requireAuth(),
  checkRole("org:admin"),
  controller.poolContext,controller.createOrgCheckout,
);

/**
 * @openapi
 * /v1/licensing/seat-pools:
 *   get:
 *     summary: Get seat pools
 *     description: Fetch organization seat pool. Requires org:admin role.
 *     tags:
 *       - Licensing
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Seat pool lists.
 */
router.get(
  "/seat-pools",
  requireAuth(),
  checkRole("org:admin"),
  controller.poolContext,controller.getSeatPools,
);

/**
 * @openapi
 * /v1/licensing/classrooms/{classroomId}/summary:
 *   get:
 *     summary: Get classroom license summary
 *     description: Retrieve license distribution summary for classroom. Requires org:admin role.
 *     tags:
 *       - Licensing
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
 *         description: Summary stats.
 */
router.get(
  "/classrooms/:classroomId/summary",
  requireAuth(),
  checkRole("org:admin"),
  controller.getClassroomSummary,
);

/**
 * @openapi
 * /v1/licensing/classrooms/{classroomId}/roster-seats:
 *   get:
 *     summary: Get classroom roster seat allocation
 *     description: Fetch detailed distribution list of seats in the roster. Requires org:admin role.
 *     tags:
 *       - Licensing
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
 *         description: Distribution list.
 */
router.get(
  "/classrooms/:classroomId/roster-seats",
  requireAuth(),
  checkRole("org:admin"),
  controller.getRosterSeats,
);

/**
 * @openapi
 * /v1/licensing/classrooms/{classroomId}/roster-seats:
 *   delete:
 *     summary: Clear classroom roster
 *     description: Remove all roster entries without unenrolling students who already joined. Requires org:admin role.
 *     tags:
 *       - Licensing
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
 *         description: Number of roster entries removed and active claims detached.
 */
router.delete(
  "/classrooms/:classroomId/roster-seats",
  requireAuth(),
  checkRole("org:admin"),
  controller.clearRoster,
);

/**
 * @openapi
 * /v1/licensing/classrooms/{classroomId}/roster-seats/{seatId}:
 *   delete:
 *     summary: Remove a single classroom roster seat
 *     description: Remove one roster entry without unenrolling a student who already joined. Requires org:admin role.
 *     tags:
 *       - Licensing
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: classroomId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *       - name: seatId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Roster entry removed and any active claim detached.
 *       404:
 *         description: Roster seat not found in this classroom.
 */
router.delete(
  "/classrooms/:classroomId/roster-seats/:seatId",
  requireAuth(),
  checkRole("org:admin"),
  controller.removeRosterSeat,
);

/**
 * @openapi
 * /v1/licensing/classrooms/{classroomId}/roster-import:
 *   post:
 *     summary: Import roster
 *     description: Submit rows or CSV and optional Blackboard identifiers from the roster preview. Include its digest for stale-preview protection. Dual-file imports require this digest.
 *     tags:
 *       - Licensing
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
 *         description: Import log record.
 */
/**
 * @openapi
 * /v1/licensing/classrooms/{classroomId}/roster-import/preview:
 *   post:
 *     summary: Preview roster identities, seat availability and changes without writing
 *     tags: [Licensing]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: classroomId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               csv: { type: string }
 *               rows: { type: array, items: { type: object, additionalProperties: { type: string } } }
 *               blackboard: { type: array, items: { type: object, additionalProperties: { type: string } } }
 *     responses:
 *       200: { description: Classroom-scoped results }
 *       403: { description: Classroom access required }
 */
router.post("/classrooms/:classroomId/roster-import/preview",requireAuth(),checkRole("org:admin"),controller.previewRoster);
router.post(
  "/classrooms/:classroomId/roster-import",
  requireAuth(),
  checkRole("org:admin"),
  controller.importRoster,
);

router.get(
  "/seat-reservations",
  requireAuth(),
  checkRole("org:admin"),
  controller.poolContext,controller.getSeatReservations,
);

router.post(
  "/seat-reservations",
  requireAuth(),
  checkRole("org:admin"),
  controller.poolContext,controller.createSeatReservation,
);

router.delete(
  "/seat-reservations/:id",
  requireAuth(),
  checkRole("org:admin"),
  controller.poolContext,controller.revokeSeatReservation,
);

router.post(
  "/admin/grant-seat",
  requireAuth(),
  checkRole("org:admin"),
  controller.grantSeat,
);

module.exports = router;
