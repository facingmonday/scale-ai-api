const { dueAt } = require("../../lib/challengeDue");
const mongoose = require("mongoose");
const Challenge = require("../challenge/challenge.model");
const Decision = require("../decision/decision.model");
const Ledger = require("../ledger/ledger.model");
const Definition = require("../variableDefinition/variableDefinition.model");
const Value = require("../variableDefinition/variableValue.model");
const Metric = require("../metricDefinition/metricDefinition.model");
const Enrollment = require("../enrollment/enrollment.model");
const Notification = require("../notifications/notifications.model");
const Outcome = require("../outcome/outcome.model");
const Event = require("./activityEvent.model");
const View = require("./challengeView.model");

const LABELS = {
  MANUAL: "Manual",
  DEFAULTS: "Defaults used",
  FORWARDED_PREVIOUS: "Forwarded",
  AI: "AI generated",
  AI_FALLBACK: "AI fallback",
  SKIPPED: "Skipped",
  PENDING: "Awaiting submission",
  MISSING: "No decision recorded",
  UNKNOWN: "Method not recorded",
  NOT_APPLICABLE: "Not applicable",
};
const ACTION_LABELS = {
  submit: "Manual submission saved",
  update: "Manual submission updated",
  decision_generated: "Automatic decision created",
  first_view: "Challenge first viewed",
  skipped: "Skipped by challenge policy",
  decisions_reset: "Decisions reset",
  opened: "Challenge opened",
  reopened: "Challenge reopened",
  submissions_closed: "Submissions closed",
  unpublished: "Challenge unpublished",
};
const time = (value) =>
  value && Number.isFinite(new Date(value).getTime())
    ? new Date(value).getTime()
    : null;
const id = (value) => (value ? String(value) : null);
const fail = (message, statusCode) =>
  Object.assign(new Error(message), { statusCode });
const read = (query) => query.maxTimeMS(10000).lean();

function dates(challenge) {
  const history = challenge.activityHistory || [];
  const opened = [...history]
    .reverse()
    .find((e) => ["opened", "reopened"].includes(e.action));
  const closed = [...history]
    .reverse()
    .find(
      (e) =>
        e.action === "submissions_closed" &&
        (!opened || time(e.at) >= time(opened.at)),
    );
  return {
    openedAt: opened?.at || null,
    closedAt:
      challenge.isClosed || challenge.isLockedForStudents
        ? closed?.at || null
        : null,
    scheduledOpenAt: challenge.publishAt || null,
    scheduledCloseAt: challenge.closeSubmissionsAt || null,
  };
}

function eligibility(challenge, enrollments, timing) {
  const end =
    time(timing.closedAt) ??
    time(challenge.closeSubmissionsAt) ??
    time(challenge.submissionDeadlineAt);
  const start = time(timing.openedAt) ?? time(challenge.publishAt);
  if (!enrollments.length) return "unknown";
  if (end === null && start === null) return "unknown";
  const evidence = enrollments.map((enrollment) => {
    const joined = time(enrollment.joinedAt),
      removed = enrollment.isRemoved ? time(enrollment.removedAt) : null;
    if (joined === null || (enrollment.isRemoved && removed === null))
      return "unknown";
    if (
      (end !== null && joined > end) ||
      (start !== null && removed !== null && removed < start)
    )
      return "outside";
    // A student removed during an availability window did overlap that challenge,
    // but cannot safely be presumed eligible for its closing missing-work policy.
    if (end !== null)
      return removed === null || end <= removed ? "eligible" : "unknown";
    if (removed === null && joined <= Date.now()) return "eligible";
    return "unknown";
  });
  return evidence.includes("eligible")
    ? "eligible"
    : evidence.includes("unknown")
      ? "unknown"
      : "outside";
}

function classify({
  challenge,
  decision,
  ledger,
  events = [],
  enrollments = [],
  timing = dates(challenge),
}) {
  const resets = events.filter((e) => e.action === "decisions_reset");
  const resetAt = Math.max(0, ...resets.map((e) => time(e.at) || 0));
  const currentEvents = events.filter((e) => (time(e.at) || 0) > resetAt);
  const manual = currentEvents.some((e) =>
    ["submit", "update"].includes(e.action),
  );
  const eligible = eligibility(challenge, enrollments, timing);
  let status,
    inferred = false,
    explanation = null;
  if (
    eligible === "outside" &&
    !manual &&
    decision?.generation?.method !== "MANUAL"
  )
    status = "NOT_APPLICABLE";
  else if (decision)
    status = LABELS[decision.generation?.method]
      ? decision.generation.method
      : "UNKNOWN";
  else {
    const skip = currentEvents.find(
      (e) =>
        e.action === "skipped" && e.runId === challenge.participationRun?.id,
    );
    if (skip && challenge.isClosed && !manual && !ledger) status = "SKIPPED";
    else if (!challenge.isClosed && !challenge.isLockedForStudents)
      status = "PENDING";
    else if (
      challenge.isClosed &&
      challenge.missingSubmissionPolicy === "SKIP" &&
      !ledger &&
      !manual &&
      eligible === "eligible" &&
      !challenge.participationRun &&
      !resetAt
    ) {
      status = "SKIPPED";
      inferred = true;
      explanation =
        "Inferred from the current Skip policy and missing decision. The historical policy, skip time, and actor were not recorded.";
    } else status = "MISSING";
  }
  if (status === "NOT_APPLICABLE")
    explanation =
      "This challenge falls outside the student's recorded enrollment period.";
  if (status === "MISSING" && resetAt)
    explanation =
      "Decisions were reset. Earlier activity is retained as history.";
  return { status, label: LABELS[status], inferred, explanation, resetAt };
}

function scopedDefinitions(definitions, challengeId) {
  const map = new Map();
  for (const def of [...definitions].sort(
    (a, b) => Number(!!a.challengeId) - Number(!!b.challengeId),
  )) {
    if (!def.challengeId || id(def.challengeId) === id(challengeId))
      map.set(`${def.appliesTo}:${def.key}`, def);
  }
  return map;
}
function answerRows(decision, values, definitions, snapshot) {
  const groups = {
    decision: values,
    challenge: decision?.challengeVariableAnswers || {},
  };
  return Object.entries(groups)
    .flatMap(([scope, answers]) =>
      Object.entries(answers || {}).map(([key, value]) => {
        const qualified = `${scope}:${key}`,
          definition = definitions.get(qualified);
        return {
          key,
          scope,
          label: snapshot?.labels?.[qualified] || definition?.label || key,
          value,
          defaultValue: snapshot
            ? (snapshot.defaults?.[qualified] ?? null)
            : (definition?.defaultValue ?? null),
        };
      }),
    )
    .sort(
      (a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key),
    );
}

async function loadReport({
  organizationId,
  classroomId,
  studentId,
  classroom,
  challengeId,
}) {
  const scope = {
    organization: new mongoose.Types.ObjectId(organizationId),
    classroomId: new mongoose.Types.ObjectId(classroomId),
  };
  const userId = new mongoose.Types.ObjectId(studentId);
  const challengeQuery = {
    ...scope,
    isPublished: true,
    week: { $ne: 0 },
    $or: [{ publishAt: null }, { publishAt: { $lte: new Date() } }],
  };
  if (challengeId)
    challengeQuery._id = new mongoose.Types.ObjectId(challengeId);
  // Raw/lean reads are deliberate: model defaults must never turn legacy provenance into MANUAL.
  const [challenges, enrollments, metricDefinitions] = await Promise.all([
    read(
      Challenge.find(challengeQuery)
        .select(
          "title description week createdDate isPublished isClosed isLockedForStudents publishAt closeSubmissionsAt submissionDeadlineAt activityHistory participationRun missingSubmissionPolicy automationStatus isFeedbackReleased feedbackReleaseMode automatedProcessedAt",
        )
        .sort({ week: -1, createdDate: -1, _id: -1 }),
    ),
    read(
      Enrollment.find({ ...scope, userId, role: "member" }).select(
        "joinedAt createdDate removedAt isRemoved",
      ),
    ),
    read(Metric.find({ ...scope, isActive: true })),
  ]);
  if (!enrollments.length)
    throw fail("Student is not associated with this classroom", 404);
  if (challengeId && !challenges.length)
    throw fail("Published challenge not found", 404);
  const ids = challenges.map((c) => c._id);
  const [decisions, ledgers, events, views, definitions, receipts, outcomes] =
    await Promise.all([
      read(
        Decision.find({ ...scope, userId, challengeId: { $in: ids } }).select(
          "challengeId generation submittedAt studentSubmittedAt studentLastSubmittedAt processingStatus ledgerEntryId lastActivityEventId challengeVariableAnswers",
        ),
      ),
      read(
        Ledger.find({
          ...scope,
          userId,
          challengeId: { $in: [...ids, null] },
        }).select(
          "challengeId decisionId metrics summary createdDate updatedDate",
        ),
      ),
      read(
        Event.find({
          ...scope,
          userId,
          challengeId: { $in: [...ids, null] },
        }).sort({ at: -1, _id: -1 }),
      ),
      read(View.find({ ...scope, userId, challengeId: { $in: ids } })),
      read(
        Definition.find({
          ...scope,
          appliesTo: { $in: ["decision", "challenge"] },
          challengeId: { $in: [...ids, null] },
        }).select("key label defaultValue appliesTo challengeId isActive"),
      ),
      read(
        Notification.find({
          organization: scope.organization,
          "recipient.id": userId,
          templateSlug: "decision-receipt",
          "decisionReceipt.classroomId": scope.classroomId,
          "decisionReceipt.challengeId": { $in: ids },
          "decisionReceipt.activityEventId": null,
          "decisionReceipt.kind": { $in: ["submit", "update"] },
          "decisionReceipt.savedAt": { $type: "date" },
        }).select(
          "decisionReceipt templateData.variables templateData.challengeVariableAnswers templateData.labels",
        ),
      ),
      read(
        Outcome.find({
          organization: scope.organization,
          challengeId: { $in: ids },
        }).select("challengeId"),
      ),
    ]);
  const values = decisions.length
    ? await read(
        Value.find({
          ...scope,
          appliesTo: "decision",
          ownerId: { $in: decisions.map((d) => d._id) },
        }).select("ownerId variableKey value"),
      )
    : [];
  const decisionsByChallenge = new Map(
    decisions.map((d) => [id(d.challengeId), d]),
  );
  const ledgersByChallenge = new Map(
    ledgers.map((entry) => [id(entry.challengeId), entry]),
  );
  const viewsByChallenge = new Map(views.map((v) => [id(v.challengeId), v]));
  const valuesByDecision = new Map();
  for (const value of values) {
    const key = id(value.ownerId);
    if (!valuesByDecision.has(key)) valuesByDecision.set(key, {});
    valuesByDecision.get(key)[value.variableKey] = value.value;
  }
  const receiptEvents = receipts.map((r) => ({
    id: `receipt:${r._id}`,
    action: r.decisionReceipt.kind,
    challengeId: r.decisionReceipt.challengeId,
    decisionId: r.decisionReceipt.decisionId,
    at: r.decisionReceipt.savedAt,
    source: "student",
    answers: r.templateData,
  }));
  const allEvents = [...events, ...receiptEvents];
  const ledgerEntries = [];
  let unreleasedCount = 0;
  const rows = challenges.map((challenge) => {
    const key = id(challenge._id),
      decision = decisionsByChallenge.get(key),
      ledger = ledgersByChallenge.get(key);
    const rowEvents = allEvents.filter(
      (e) => !e.challengeId || id(e.challengeId) === key,
    );
    const timing = dates(challenge);
    const participation = classify({
      challenge,
      decision,
      ledger,
      events: rowEvents,
      enrollments,
      timing,
    });
    const submitted = rowEvents
      .filter(
        (e) =>
          ["submit", "update"].includes(e.action) &&
          time(e.at) > participation.resetAt,
      )
      .sort((a, b) => time(b.at) - time(a.at));
    const snapshot = rowEvents.find(
      (e) => id(e._id) === id(decision?.lastActivityEventId),
    )?.answers;
    const answers = answerRows(
      decision,
      valuesByDecision.get(id(decision?._id)) || {},
      scopedDefinitions(definitions, key),
      snapshot,
    );
    const decisionAnswers = answers.filter(
      (answer) => answer.scope === "decision",
    );
    const complete =
      ledger &&
      (decision
        ? decision.processingStatus === "completed" &&
          (!decision.ledgerEntryId ||
            id(decision.ledgerEntryId) === id(ledger._id))
        : challenge.isClosed && !!challenge.automatedProcessedAt);
    const released =
      !!challenge.isFeedbackReleased ||
      challenge.feedbackReleaseMode === "IMMEDIATE";
    if (complete) {
      ledgerEntries.push(ledger);
      if (!released) unreleasedCount += 1;
    }
    const view = viewsByChallenge.get(key);
    const result = {
      challengeId: key,
      title: challenge.title,
      dueAt: dueAt(challenge),
      week: challenge.week,
      decisionId: id(decision?._id),
      ledgerId: id(ledger?._id),
      method: decision?.generation?.method || null,
      ...participation,
      ...timing,
      processingStatus: decision?.processingStatus || null,
      lifecycle: challenge.isClosed
        ? "Closed"
        : challenge.isLockedForStudents
          ? "Locked"
          : "Open",
      isPublished: true,
      isClosed: !!challenge.isClosed,
      outcomeSet: outcomes.some((o) => id(o.challengeId) === key),
      feedbackReleased: released,
      firstViewedAt: view?.firstViewedAt || null,
      lastViewedAt: view?.lastViewedAt || null,
      ...require("../decision/completion").completion(challenge, decision, enrollments.find((e) => !e.isRemoved) || enrollments[0]),
      recordedSubmissionCount: submitted.length,
      decisionCreatedAt: decision?.submittedAt || null,
      summary: decisionAnswers
        .slice(0, 2)
        .map(({ label, value }) => ({ label, value })),
      answerCount: decisionAnswers.length,
    };
    if (challengeId) {
      result.description = challenge.description || "";
      result.resultNarrative = ledger?.summary || "";
      result.answers = answers;
      result.defaultsSource = snapshot ? "captured" : "current";
      result.timeline = [
        ...rowEvents.map((e) => ({
          id: id(e._id) || e.id,
          action: e.action,
          at: e.at,
          source: e.source,
          title: ACTION_LABELS[e.action] || e.action,
          method: e.method || null,
        })),
        ...(challenge.activityHistory || []).map((e) => ({
          id: e.key,
          action: e.action,
          at: e.at,
          source: e.source,
          title: ACTION_LABELS[e.action] || e.action,
        })),
      ].sort(
        (a, b) =>
          time(b.at) - time(a.at) || String(b.id).localeCompare(String(a.id)),
      );
    }
    return result;
  });
  const counts = Object.fromEntries(
    Object.keys(LABELS).map((status) => [
      status,
      rows.filter((r) => r.status === status).length,
    ]),
  );
  const initial = ledgersByChallenge.get(null) || null;
  const usesInitial =
    initial &&
    (!ledgerEntries.length ||
      metricDefinitions.some(
        (definition) =>
          ["last", "none"].includes(definition.aggregation) &&
          initial.metrics?.[definition.key] != null &&
          !ledgerEntries.some(
            (entry) => entry.metrics?.[definition.key] != null,
          ),
      ));
  const contributing = [...ledgerEntries, ...(usesInitial ? [initial] : [])];
  const updateTimes = contributing
    .map((entry) => time(entry.updatedDate) ?? time(entry.createdDate))
    .filter((value) => value !== null);
  return {
    classroomId: String(classroomId),
    studentId: String(studentId),
    classroomName: classroom.name,
    timezone: classroom.automationSettings?.timezone || "America/Chicago",
    rows,
    summary: {
      total: rows.length,
      counts,
      inferredSkipped: rows.filter((r) => r.inferred).length,
    },
    metricDefinitions,
    ledger: {
      entries: ledgerEntries.map(({ _id, metrics }) => ({
        id: id(_id),
        metrics,
      })),
      initial: initial ? { metrics: initial.metrics } : null,
      unreleasedCount,
      updatedAt: updateTimes.length ? new Date(Math.max(...updateTimes)) : null,
    },
  };
}

module.exports = {
  loadReport,
  classify,
  dates,
  eligibility,
  answerRows,
  scopedDefinitions,
  LABELS,
  ACTION_LABELS,
  fail,
};
