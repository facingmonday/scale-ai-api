const express = require("express");
const { Webhook } = require("svix");
const Run = require("../../ai/teacherChat/run.model");
const StudentRun = require("../../ai/studentChat/run.model");
const router = express.Router();

function verify(payload, headers, secret = process.env.OPENAI_WEBHOOK_SECRET) {
  if (!secret) throw new Error("Webhook secret is not configured");
  // OpenAI and Svix implement the Standard Webhooks signature format.
  return new Webhook(secret).verify(payload, {
    "svix-id": headers["webhook-id"],
    "svix-timestamp": headers["webhook-timestamp"],
    "svix-signature": headers["webhook-signature"],
  });
}
router.post(
  "/",
  express.raw({ type: "application/json", limit: "1mb" }),
  async (req, res) => {
    // Optional wakeup path. Session polling runs independently of this endpoint.
    if (!process.env.OPENAI_WEBHOOK_SECRET)
      return res.status(404).json({ error: "OpenAI webhook is disabled" });
    let event;
    try {
      event = verify(req.body, req.headers);
    } catch {
      return res.status(400).json({ error: "Invalid webhook signature" });
    }
    if (
      !event.type?.startsWith("agent.session.") ||
      typeof event.data?.id !== "string"
    )
      return res.sendStatus(200);
    try {
      // Treat a signed event only as a wakeup. Execution retrieves authoritative
      // state; repeated or out-of-order webhooks cannot duplicate work.
      await Run.updateMany(
        { sessionId: event.data.id, active: true },
        { $set: { nextCheckAt: new Date() } },
      );
      await StudentRun.updateMany(
        { sessionId: event.data.id, active: true },
        { $set: { nextCheckAt: new Date() } },
      );
      return res.sendStatus(200);
    } catch {
      return res.sendStatus(503);
    }
  },
);
module.exports = router;
module.exports.verify = verify;
