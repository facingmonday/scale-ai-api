/**
 * Challenge Service Routes
 *
 * Provides endpoints for managing challenges (weekly simulation contexts).
 * Includes admin routes (creating, publishing, managing challenges) and student routes (viewing challenges).
 * Mounted at: /v1/admin/challenges and /v1/student/challenges
 */
const express = require("express");
const controller = require("./challenge.controller");
const router = express.Router();

const {
  requireAuth,
  checkRole,
  requireMemberAuth,
} = require("../../middleware/auth");

// Challenge email management shares challenge administration permissions.
const emailController = require("./challengeEmail.controller");
const emailBase = "/admin/challenges/:challengeId";
router.get(`${emailBase}/emails`, requireAuth(), checkRole("org:admin"), emailController.list);
router.post(`${emailBase}/emails/preview`, requireAuth(), checkRole("org:admin"), emailController.preview);
router.post(`${emailBase}/emails`, requireAuth(), checkRole("org:admin"), emailController.send);
router.post(`${emailBase}/reminders`, requireAuth(), checkRole("org:admin"), emailController.schedule);
router.put(`${emailBase}/reminders/:reminderId`, requireAuth(), checkRole("org:admin"), emailController.schedule);
router.delete(`${emailBase}/reminders/:reminderId`, requireAuth(), checkRole("org:admin"), emailController.cancel);

// Admin routes - require org:admin role
// Put specific routes before parameterized routes
const wizardController = require("./challengeWizard.controller");
/**
 * @openapi
 * /v1/admin/challenges/wizard/suggestions:
 *   post:
 *     summary: Suggest three alternatives for a challenge wizard step
 *     description: Read-only generation scoped to an authorized classroom. Accepts classroomId, step (challenge, variable, outcome), accepted draft, optional direction, and recent rejected summaries.
 *     tags: [Challenges]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [classroomId, step]
 *             properties:
 *               classroomId: { type: string }
 *               step: { type: string, enum: [challenge, variable, outcome] }
 *               draft: { type: object }
 *               direction: { type: string, maxLength: 1000 }
 *               rejected: { type: array, maxItems: 12, items: { type: string, maxLength: 800 } }
 *     responses:
 *       200: { description: Three typed candidates in data.candidates. }
 *       502: { description: Generation failed or returned invalid suggestions. }
 * /v1/admin/challenges/wizard/schedule:
 *   post:
 *     summary: Propose a future challenge schedule from classroom history
 *     description: Accepts classroomId; returns data.schedule, data.timeZone, and data.explanation. Local date strings are in the classroom timezone.
 *     tags: [Challenges]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [classroomId]
 *             properties:
 *               classroomId: { type: string }
 *     responses:
 *       200: { description: Schedule proposed at least 24 hours in the future. }
 * /v1/admin/challenges/wizard:
 *   post:
 *     summary: Create a reviewed wizard challenge without another AI call
 *     description: Saves challenge, variable definitions, unapproved outcome, and the reviewed schedule after validating the complete draft. Suggested dates are editable; creation has no minimum opening lead time. Uses the existing creation response envelope.
 *     tags: [Challenges]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [classroomId, draft, schedule]
 *             properties:
 *               classroomId: { type: string }
 *               draft: { type: object, description: "Contains challenge (title and description), variables, and outcome (notes and hiddenNotes)." }
 *               schedule: { type: object, description: "Existing challenge schedule and processing fields, using classroom-local dates." }
 *     responses:
 *       201: { description: Challenge and related records created. }
 *       400: { description: Draft or schedule failed validation. }
 */
router.post("/admin/challenges/wizard/suggestions", requireAuth(), checkRole("org:admin"), wizardController.suggestions);
router.post("/admin/challenges/wizard/schedule", requireAuth(), checkRole("org:admin"), wizardController.schedule);
router.post("/admin/challenges/wizard", requireAuth(), checkRole("org:admin"), wizardController.create);
/**
 * @openapi
 * /v1/admin/challenges:
 *   post:
 *     summary: Create challenge
 *     description: Define a new scenario challenge in the classroom. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       201:
 *         description: Created successfully.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Challenge'
 */
router.post(
  "/admin/challenges",
  requireAuth(),
  checkRole("org:admin"),
  controller.createScenario,
);

/**
 * @openapi
 * /v1/admin/challenges/ai:
 *   post:
 *     summary: Create a challenge with AI
 *     description: Generate and create a challenge, its student variables, schedule, and optional outcome from instructor source text. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [classroomId, prompt]
 *             properties:
 *               classroomId:
 *                 type: string
 *               prompt:
 *                 type: string
 *               timeZone:
 *                 type: string
 *                 example: America/Chicago
 *     responses:
 *       201:
 *         description: Challenge generated and created successfully.
 */
router.post(
  "/admin/challenges/ai",
  requireAuth(),
  checkRole("org:admin"),
  controller.createScenarioWithAI,
);

/**
 * @openapi
 * /v1/admin/challenges/{challengeId}:
 *   put:
 *     summary: Update challenge
 *     description: Update challenge details. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: challengeId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Updated successfully.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Challenge'
 */
router.put(
  "/admin/challenges/:challengeId",
  requireAuth(),
  checkRole("org:admin"),
  controller.updateScenario,
);

/**
 * @openapi
 * /v1/admin/challenges/{challengeId}/publish:
 *   post:
 *     summary: Publish challenge
 *     description: Set challenge status to active/published so students can submit decisions. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: challengeId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Published successfully.
 */
router.post(
  "/admin/challenges/:challengeId/publish",
  requireAuth(),
  checkRole("org:admin"),
  controller.publishScenario,
);

/**
 * @openapi
 * /v1/admin/challenges/{challengeId}/unpublish:
 *   post:
 *     summary: Unpublish challenge
 *     description: Hide challenge from students. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: challengeId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Unpublished successfully.
 */
router.post(
  "/admin/challenges/:challengeId/unpublish",
  requireAuth(),
  checkRole("org:admin"),
  controller.unpublishScenario,
);

/**
 * @openapi
 * /v1/admin/challenges/{challengeId}/preview:
 *   post:
 *     summary: Preview challenge outcomes for the classroom
 *     description: Runs fresh, synthetic Week 0 simulations in memory for the classroom without creating decisions, jobs, ledgers, notifications, or student feedback. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: challengeId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               targets:
 *                 type: array
 *                 description: Optional failed cases to retry. Omit to run every applicable case for the classroom.
 *                 items:
 *                   type: object
 *                   required: [case]
 *                   properties:
 *                     case:
 *                       type: string
 *                       enum: [baseline, absence_penalty]
 *     responses:
 *       200:
 *         description: Complete or partial synthetic preview results.
 *       400:
 *         description: Invalid retry target.
 *       409:
 *         description: Synthetic preview readiness checks failed.
 *       502:
 *         description: Every requested simulation case failed.
 */
router.post(
  "/admin/challenges/:challengeId/preview",
  requireAuth(),
  checkRole("org:admin"),
  controller.previewScenario,
);

/**
 * @openapi
 * /v1/admin/challenges/{challengeId}/rerun:
 *   post:
 *     summary: Rerun simulation jobs
 *     description: Retrigger calculations for all store outcomes for this scenario. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: challengeId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Rerun jobs enqueued.
 */
router.post(
  "/admin/challenges/:challengeId/rerun",
  requireAuth(),
  checkRole("org:admin"),
  controller.rerunScenario,
);

/**
 * @openapi
 * /v1/admin/challenges/{challengeId}/cancel-batch-and-rerun:
 *   post:
 *     summary: Cancel batch job and rerun
 *     description: Cancel running OpenAI Batch execution and trigger a rerun. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: challengeId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Batch cancelled and rerun initiated.
 */
router.post(
  "/admin/challenges/:challengeId/cancel-batch-and-rerun",
  requireAuth(),
  checkRole("org:admin"),
  controller.cancelBatchAndRerunScenario,
);

/** Stop an in-progress calculation, discard its results, and reopen submissions. */
router.post(
  "/admin/challenges/:challengeId/stop-calculation-and-reopen",
  requireAuth(),
  checkRole("org:admin"),
  controller.stopCalculationAndReopenScenario
);

/**
 * @openapi
 * /v1/admin/challenges/{challengeId}/release-feedback:
 *   post:
 *     summary: Release outcome feedback
 *     description: Release AI outcomes and feedback text to students. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: challengeId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Feedback released.
 */
router.post(
  "/admin/challenges/:challengeId/release-feedback",
  requireAuth(),
  checkRole("org:admin"),
  controller.releaseFeedbackScenario,
);

/** Generate or regenerate the teacher-only challenge debrief. */
router.post(
  "/admin/challenges/:challengeId/debrief",
  requireAuth(),
  checkRole("org:admin"),
  controller.generateScenarioDebrief,
);

/**
 * @openapi
 * /v1/admin/challenges/{challengeId}/export:
 *   post:
 *     summary: Export challenge submissions
 *     description: Trigger CSV export of all submissions for this challenge. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: challengeId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Export file trigger.
 */
router.post(
  "/admin/challenges/:challengeId/export",
  requireAuth(),
  checkRole("org:admin"),
  controller.exportScenario,
);

/**
 * @openapi
 * /v1/admin/challenges:
 *   get:
 *     summary: Get all challenges (Instructor)
 *     description: Retrieve all challenge definitions. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: List of challenges.
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Challenge'
 */
router.get(
  "/admin/challenges",
  requireAuth(),
  checkRole("org:admin"),
  controller.getScenarios,
);

/**
 * @openapi
 * /v1/admin/challenges/current:
 *   get:
 *     summary: Get current active challenge
 *     description: Fetch the current weekly challenge. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Active challenge details.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Challenge'
 */
router.get(
  "/admin/challenges/current",
  requireAuth(),
  checkRole("org:admin"),
  controller.getCurrentScenarioForAdmin,
);

/** Get challenge by id - must come after specific routes */
/**
 * @openapi
 * /v1/admin/challenges/{id}:
 *   get:
 *     summary: Get challenge by ID (Instructor)
 *     description: Fetch detailed challenge parameters. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Challenge details.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Challenge'
 */
router.get(
  "/admin/challenges/:id",
  requireAuth(),
  checkRole("org:admin"),
  controller.getScenarioById,
);

/**
 * @openapi
 * /v1/admin/challenges/{challengeId}:
 *   delete:
 *     summary: Delete challenge
 *     description: Delete a challenge record. Requires org:admin role.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: challengeId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Deleted successfully.
 */
router.delete(
  "/admin/challenges/:challengeId",
  requireAuth(),
  checkRole("org:admin"),
  controller.deleteScenario,
);

/**
 * @openapi
 * /v1/admin/challenges/{challengeId}/processing-settings:
 *   patch:
 *     summary: Update result processing settings between calculation runs
 *     tags: [Challenges]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: challengeId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               simulationMode: { type: string, enum: [direct, batch] }
 *               simulationConcurrency: { type: integer, minimum: 1, maximum: 20 }
 *     responses:
 *       200: { description: Updated challenge }
 *       400: { description: Invalid settings }
 *       403: { description: Classroom administrator access required }
 *       409: { description: Calculation is queued or active }
 */
router.patch(
  "/admin/challenges/:challengeId/processing-settings",
  requireAuth(),
  checkRole("org:admin"),
  controller.updateProcessingSettings,
);

// Student routes - require authenticated member

/**
 * @openapi
 * /v1/student/challenges/current:
 *   get:
 *     summary: Get current challenge (Student)
 *     description: Fetch active weekly challenge for the classroom.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Current challenge details.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Challenge'
 */
router.get(
  "/student/challenges/current",
  requireMemberAuth(),
  require("../classroom/learnerAccess").guard("classroom"),
  controller.getCurrentScenario,
);

/**
 * @openapi
 * /v1/student/challenges/{id}:
 *   get:
 *     summary: Get challenge details (Student)
 *     description: Get specific challenge parameters.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Challenge details.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Challenge'
 */
router.get(
  "/student/challenges/:id",
  requireMemberAuth(),
  require("../classroom/learnerAccess").guard("challenge"),
  controller.getScenarioByIdForStudent,
);

/**
 * @openapi
 * /v1/student/challenges:
 *   get:
 *     summary: Get all classroom challenges (Student)
 *     description: Retrieve all challenge records for the current user's classroom.
 *     tags:
 *       - Challenges
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: List of challenges.
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Challenge'
 */
router.get(
  "/student/challenges",
  requireMemberAuth(),
  require("../classroom/learnerAccess").guard("classroom"),
  controller.getStudentScenariosByClassroom,
);

module.exports = router;
