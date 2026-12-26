const express = require("express");
const controller = require("./files.controller");
const router = express.Router();
const { requireAuth, requireActiveClassroom } = require("../../middleware/auth");
const { upload } = require("../../lib/spaces");

/**
 * @openapi
 * /v1/files/{id}/download:
 *   get:
 *     summary: Download a Vault file visible to the current classroom member
 *     security: [{ BearerAuth: [] }]
 *     tags: [Files]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: header, name: x-classroom, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Private file download
 *         content:
 *           application/octet-stream:
 *             schema: { type: string, format: binary }
 *       403: { description: Classroom access required }
 *       404: { description: File unavailable }
 */
router.get("/:id/download", requireAuth(), requireActiveClassroom(), controller.download);
router.get("/", requireAuth(), requireActiveClassroom(), controller.get);
router.post(
  "/upload",
  requireAuth(),
  requireActiveClassroom(),
  upload("vault").single("file"),
  controller.uploadFile
);
router.put("/:id", requireAuth(), requireActiveClassroom(), controller.update);
router.delete("/:id", requireAuth(), requireActiveClassroom(), controller.remove);
router.post("/:id/copy", requireAuth(), requireActiveClassroom(), controller.copy);

module.exports = router;
