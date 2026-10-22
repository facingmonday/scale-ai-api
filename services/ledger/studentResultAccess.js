// Shared by the student challenge response and the read-only assistant.
function canStudentViewResults(challenge, decision, ledgerEntry) {
  if (decision?.processingStatus !== "completed" || !ledgerEntry) return false;
  if (challenge?.feedbackReleaseMode === "IMMEDIATE") return true;
  if (!challenge?.feedbackReleaseMode) {
    return Boolean(challenge?.isFeedbackReleased || challenge?.isClosed);
  }
  return challenge?.isFeedbackReleased === true;
}
module.exports = { canStudentViewResults };
