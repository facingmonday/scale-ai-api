const test = require("node:test");
const assert = require("node:assert/strict");
const { completion, submissionStatus } = require("./completion");
const now = new Date("2027-03-04");
const open = { isPublished: true, submissionDeadlineAt: now };
const closed = { ...open, isLockedForStudents: true };
const state = (challenge, decision, student) =>
  completion(challenge, decision, student, now).completionStatus;

test("only student evidence counts, regardless of decision source, processing, or resulting values", () => {
  for (const method of [
    "MANUAL",
    "DEFAULTS",
    "AI",
    "AI_FALLBACK",
    "FORWARDED_PREVIOUS",
    null,
  ]) {
    const decision = {
      generation: { method },
      submittedAt: now,
      processingStatus: "completed",
    };
    assert.equal(state(closed, decision), "NOT_COMPLETED");
    assert.equal(submissionStatus(closed, decision).submitted, false);
    assert.equal(
      state(closed, { ...decision, studentSubmittedAt: now }),
      "COMPLETED",
    );
  }
});

test("deadline, lock, reopening, reset and enrollment eligibility remain distinct", () => {
  assert.equal(state({ ...open, isPublished: false }), "UPCOMING");
  assert.equal(state({ ...open, submissionDeadlineAt: null }), "PENDING");
  assert.equal(state(open), "OVERDUE");
  assert.equal(state(closed), "NOT_COMPLETED");
  assert.equal(state({ ...closed, isLockedForStudents: false }), "OVERDUE");
  assert.equal(state(open, { studentSubmittedAt: now }), "COMPLETED");
  assert.equal(
    state(closed, null, { joinedAt: "2027-03-06" }),
    "NOT_APPLICABLE",
  );
  assert.equal(
    state(closed, { studentSubmittedAt: now }, { joinedAt: "2027-03-06" }),
    "COMPLETED",
  );
});
