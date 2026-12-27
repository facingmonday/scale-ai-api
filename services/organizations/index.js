/**
 * Organizations Service Routes
 * 
 * Provides endpoints for managing organizations.
 * Mounted at: /v1/organizations
 */
const express = require("express");
const { requireMemberAuth } = require("../../middleware/auth");
const organizationsController = require("./organizations.controller");
const router = express.Router();

// Get all organizations
/**
 * @openapi
 * /v1/organizations:
 *   get:
 *     summary: Get all organizations for the user
 *     description: Retrieve all organizations where the current user is a registered member.
 *     tags:
 *       - Organizations
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: List of organizations returned successfully.
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Organization'
 */
router.get(
  "/",
  requireMemberAuth(),
  organizationsController.getAllOrganizations
);

module.exports = router;
