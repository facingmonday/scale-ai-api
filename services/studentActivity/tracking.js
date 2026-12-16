const { randomUUID } = require("node:crypto");
const Event = require("./activityEvent.model");
const View = require("./challengeView.model");

function eventFields(scope, actor, source) {
  return { ...scope, actor, source, createdBy: actor, updatedBy: actor };
}

// These snapshots are audit evidence, independent of notifications or mutable defaults.
async function recordDecision(decision, variables, action, session) {
  const Definition = require("../variableDefinition/variableDefinition.model");
  const definitions = await Definition.find({
    organization: decision.organization,
    classroomId: decision.classroomId,
    appliesTo: { $in: ["decision", "challenge"] },
    isActive: true,
    $or: [{ challengeId: null }, { challengeId: decision.challengeId }],
  })
    .select("key label defaultValue appliesTo challengeId")
    .sort({ challengeId: 1 })
    .session(session)
    .lean();
  const labels = {},
    defaults = {};
  for (const def of definitions) {
    const key = `${def.appliesTo}:${def.key}`;
    labels[key] = def.label || def.key;
    defaults[key] = def.defaultValue ?? null;
  }
  const method = decision.generation?.method;
  const studentSubmitted = require("../decision/completion").hasStudentSubmission(decision);
  const [event] = await Event.create(
    [
      {
        ...eventFields(
          {
            organization: decision.organization,
            classroomId: decision.classroomId,
            challengeId: decision.challengeId,
            userId: decision.userId,
            decisionId: decision._id,
          },
          decision.updatedBy,
          studentSubmitted ? "student" : "automation",
        ),
        key: `decision:${randomUUID()}`,
        action: studentSubmitted ? action : "decision_generated",
        method,
        at: studentSubmitted ? decision.studentLastSubmittedAt || decision.studentSubmittedAt : new Date(),
        answers: {
          variables,
          challengeVariableAnswers: decision.challengeVariableAnswers || {},
          labels,
          defaults,
        },
      },
    ],
    { session },
  );
  decision.lastActivityEventId = event._id;
  return event;
}

async function recordView(scope, actor) {
  const now = new Date();
  // The unique index plus a transaction makes first-view recording retry safe.
  return View.db.transaction(async (session) => {
    const view = await View.findOneAndUpdate(
      scope,
      {
        $setOnInsert: { firstViewedAt: now, createdBy: actor },
        $max: { lastViewedAt: now },
        $set: { updatedBy: actor },
      },
      { upsert: true, new: true, session, setDefaultsOnInsert: true },
    );
    await Event.updateOne(
      { organization: scope.organization, key: `view:${view._id}` },
      {
        $setOnInsert: {
          ...eventFields(scope, actor, "student"),
          action: "first_view",
          at: view.firstViewedAt,
        },
      },
      { upsert: true, session },
    );
    return {
      firstViewedAt: view.firstViewedAt,
      lastViewedAt: view.lastViewedAt,
    };
  });
}

// Embedded in the same Challenge write: a failed state save cannot leave a false event.
function lifecycleEvents(previous, next, now = new Date()) {
  const events = [];
  const available = (c) =>
    !!c?.isPublished && (!c.publishAt || new Date(c.publishAt) <= now);
  const locked = (c) => !!(c?.isClosed || c?.isLockedForStudents);
  if (
    available(next) &&
    (!available(previous) || (locked(previous) && !locked(next)))
  ) {
    events.push({
      action:
        locked(previous) ||
        previous?.activityHistory?.some((e) =>
          ["opened", "reopened"].includes(e.action),
        )
          ? "reopened"
          : "opened",
    });
  }
  if (available(next) && locked(next) && !locked(previous))
    events.push({ action: "submissions_closed" });
  if (available(previous) && !next.isPublished)
    events.push({ action: "unpublished" });
  return events.map((event) => ({
    ...event,
    key: randomUUID(),
    at: now,
    actor: next.updatedBy || next.createdBy,
    source: /system|automation/i.test(next.updatedBy || "")
      ? "automation"
      : "instructor",
  }));
}

async function prepareParticipationRun(challenge, actor) {
  const stored = await challenge.constructor
    .findOne({ _id: challenge._id, organization: challenge.organization })
    .select("participationRun")
    .lean();
  if (stored?.participationRun && !stored.participationRun.reconciledAt)
    return stored.participationRun;
  const Decision = require("../decision/decision.model");
  challenge.participationRun = {
    id: randomUUID(),
    policy: challenge.missingSubmissionPolicy || "SKIP",
    eligibleStudentIds: await Decision.getMissingSubmissions(
      challenge.classroomId,
      challenge._id,
    ),
    startedAt: new Date(),
    actor,
    punishment: challenge.punishAbsentStudents || "none",
  };
  await challenge.save();
  return challenge.participationRun;
}

async function reconcileSkips(challengeId, organization) {
  const Challenge = require("../challenge/challenge.model");
  const Decision = require("../decision/decision.model");
  const challenge = await Challenge.findOne({ _id: challengeId, organization })
    .select("+participationRun +activityHistory")
    .lean();
  const run = challenge?.participationRun;
  if (!challenge?.isClosed || !run || run.reconciledAt) return;
  if (
    challenge.calculationCancelledAt &&
    new Date(challenge.calculationCancelledAt) >= new Date(run.startedAt)
  ) {
    await Challenge.updateOne(
      { _id: challengeId, organization, "participationRun.id": run.id },
      { $set: { "participationRun.reconciledAt": new Date() } },
    );
    return;
  }
  if (run.policy === "SKIP") {
    const scope = {
      organization,
      classroomId: challenge.classroomId,
      challengeId,
    };
    const decisions = await Decision.find(scope).select("userId").lean();
    const present = new Set(decisions.map((d) => String(d.userId)));
    // A scheduled submission lock can predate policy application by days.
    const at = run.appliedAt || new Date();
    for (const userId of run.eligibleStudentIds || []) {
      if (present.has(String(userId))) continue;
      await Event.updateOne(
        { organization, key: `skip:${run.id}:${userId}` },
        {
          $setOnInsert: {
            ...eventFields(
              { ...scope, userId },
              run.actor || "system",
              "challenge_policy",
            ),
            action: "skipped",
            at,
            runId: run.id,
            policy: run.policy,
          },
        },
        { upsert: true },
      );
    }
  }
  await Challenge.updateOne(
    {
      _id: challengeId,
      organization,
      "participationRun.id": run.id,
      isClosed: true,
    },
    { $set: { "participationRun.reconciledAt": new Date() } },
  );
}

async function deleteTracking(scope) {
  await Event.deleteMany(scope);
  await View.deleteMany(scope);
  if (scope.userId) {
    // Permanent account deletion also removes student identifiers from archived rosters.
    const Challenge = require("../challenge/challenge.model");
    const { userId, challengeId, ...classroomScope } = scope;
    const challengeScope = {
      ...classroomScope,
      ...(challengeId ? { _id: challengeId } : {}),
    };
    await Challenge.updateMany(
      { ...challengeScope, "participationRun.eligibleStudentIds": userId },
      { $pull: { "participationRun.eligibleStudentIds": userId } },
    );
    await Challenge.updateMany(
      { ...challengeScope, "participationHistory.eligibleStudentIds": userId },
      { $pull: { "participationHistory.$[].eligibleStudentIds": userId } },
    );
  }
}

async function recoverSkips() {
  const Challenge = require("../challenge/challenge.model");
  let firstError;
  const challenges = await Challenge.find({
    isClosed: true,
    "participationRun.id": { $exists: true },
    "participationRun.reconciledAt": null,
  })
    .select("_id organization")
    .limit(100)
    .maxTimeMS(5_000)
    .lean();
  for (const challenge of challenges) {
    try {
      await reconcileSkips(challenge._id, challenge.organization);
    } catch (error) {
      firstError ||= error;
      console.error("Skip activity recovery failed", {
        challengeId: String(challenge._id),
        code: error.code,
      });
    }
  }
  if (firstError) throw firstError;
}

module.exports = {
  recordDecision,
  recordView,
  lifecycleEvents,
  prepareParticipationRun,
  reconcileSkips,
  recoverSkips,
  deleteTracking,
};
