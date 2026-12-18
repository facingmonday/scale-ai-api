const express = require("express");
const controller = require("./classroom.controller");
const { requireMemberAuth } = require("../../middleware/auth");

const router = express.Router();

/**
 * @openapi
 * /v1/student/class/{classroomId}/dashboard:
 *   get:
 *     summary: Get the enrolled student's dashboard and released leaderboards
 *     tags: [Classroom]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: classroomId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Dashboard with a separate private weekly class standing.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     leaderboards:
 *                       type: array
 *                       description: Student-enabled metrics only. Scores include released challenges only.
 *                       items:
 *                         $ref: '#/components/schemas/StudentLeaderboardCategory'
 * components:
 *   schemas:
 *     StudentLeaderboardEntry:
 *       type: object
 *       properties:
 *         profileName:
 *           type: string
 *           description: Store name
 *         metricTotal:
 *           type: number
 *         rank:
 *           type: integer
 *         isTied:
 *           type: boolean
 *         isSelf:
 *           type: boolean
 *     StudentLeaderboardCategory:
 *       type: object
 *       properties:
 *         metric:
 *           $ref: '#/components/schemas/LeaderboardMetric'
 *         direction:
 *           type: string
 *           enum: [asc, desc]
 *         entries:
 *           type: array
 *           maxItems: 5
 *           items:
 *             $ref: '#/components/schemas/StudentLeaderboardEntry'
 *         ownEntry:
 *           description: The viewer's own score when ranked outside the five displayed rows.
 *           nullable: true
 *           allOf:
 *             - $ref: '#/components/schemas/StudentLeaderboardEntry'
 */
router.get(
  "/:classroomId/dashboard",
  requireMemberAuth(),
  controller.getStudentDashboard
);

module.exports = router;
