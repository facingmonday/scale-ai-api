const { createHash } = require("node:crypto");

// Run against the same enrollment, policy, adjustment and exclusion reads.
// Reproduce the October rule independently of the new evidence classifier.
function previousPoints(cell, challenge, student, now) {
  if (
    ["UNGRADED", "UPCOMING", "EXCLUDED", "EXCUSED", "ADJUSTED"].includes(
      cell.status,
    )
  )
    return cell.effectivePoints;
  if (
    cell.decisionId &&
    (!cell.generationMethod || cell.generationMethod === "MANUAL")
  )
    return cell.pointsPossible;
  const due = challenge.submissionDeadlineAt || challenge.closeSubmissionsAt;
  const end = student.isRemoved && student.removedAt;
  if (
    (due && student.joinedAt && due < student.joinedAt) ||
    (end && (due > end || challenge.publishAt > end))
  )
    return null;
  if (
    due
      ? due <= Math.min(+now, end ? +end : Infinity)
      : !end && (challenge.isLockedForStudents || challenge.isClosed)
  )
    return 0;
  return null;
}
async function reconcile(options) {
  const {
    loadContext,
    loadRows,
    parseFilters,
    BATCH_SIZE,
  } = require("./grading.service");
  const context = await loadContext({
    ...options,
    filters: parseFilters({ includeRemoved: true }),
  });
  const counts = {},
    differences = [];
  const digest = createHash("sha256");
  const students = context.roster.sort((a, b) =>
    a.userId.localeCompare(b.userId),
  );
  for (let i = 0; i < students.length; i += BATCH_SIZE) {
    for (const row of await loadRows(
      context,
      students.slice(i, i + BATCH_SIZE),
    )) {
      row.cells.forEach((cell, index) => {
        const code = cell.submissionEvidence;
        counts[code] = (counts[code] || 0) + 1;
        const previous = previousPoints(
          cell,
          context.challenges[index],
          row,
          context.now,
        );
        digest.update(
          JSON.stringify([row.userId, cell.challengeId, cell.effectivePoints]),
        );
        if (previous !== cell.effectivePoints)
          differences.push({
            userId: row.userId,
            challengeId: cell.challengeId,
            previous,
            current: cell.effectivePoints,
            evidence: code,
          });
      });
    }
  }
  return {
    evaluatedAt: context.now,
    students: students.length,
    challenges: context.challenges.length,
    counts,
    differences,
    digest: digest.digest("hex"),
  };
}
module.exports = { reconcile, previousPoints };
