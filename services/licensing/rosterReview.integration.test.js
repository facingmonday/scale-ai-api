const test = require("node:test");
const assert = require("node:assert/strict");
const {
  setupTestDb,
  teardownTestDb,
  mongoose,
} = require("../../test/helpers/db");
const { review, run, progress } = require("./rosterReview");
const Seat = require("./rosterSeat.model");
const Classroom = require("../classroom/classroom.model");
const Enrollment = require("../enrollment/enrollment.model");
const id = () => new mongoose.Types.ObjectId();

test("dual file match uses exact identities, preserves zeroes, and holds ambiguous rows", () => {
  const rows = Array.from({ length: 296 }, (_, i) => ({
    email: "student" + i + "@uark.edu",
  }));
  const blackboard = rows
    .slice(1)
    .map((_, i) => ({
      lmsUsername: "student" + i,
      studentId: String(i).padStart(6, "0"),
    }));
  const report = review({ rows, blackboard }, [], [], 250);
  const overlap = review(
    {
      rows: [
        { email: "a@example.com", studentId: "001" },
        { email: "b@example.com", lmsUsername: "a" },
      ],
    },
    [],
    [{ _id: id(), userId: id(), studentId: "001", lmsUsername: "a" }],
  );
  assert.equal(overlap.counts.review, 2);
  assert.equal(report.matched, 295);
  assert.equal(report.counts.review, 1);
  assert.equal(report.shortfall, 45);
  assert.equal(report.rows[0].studentId, "000000");
  assert.equal(review({ rows: [rows[0], rows[0]] }).counts.add, 0);
  assert.equal(
    review({ rows: [rows[0]], blackboard: [blackboard[0], blackboard[0]] })
      .matched,
    0,
  );
  assert.equal(
    review({ rows: [{ email: "student0@elsewhere.edu" }], blackboard }).matched,
    0,
  );
  assert.equal(
    review({ rows: [{ ...rows[0], studentId: "222" }], blackboard }).matched,
    0,
  );
});

test("preview, reimport and launch checks respect existing enrollments and claimed seats", async (t) => {
  await setupTestDb({ replicaSet: true });
  t.after(teardownTestDb);
  const classroom = await Classroom.create({
    name: "Spring",
    ownership: id(),
    organization: id(),
    createdBy: "teacher",
    updatedBy: "teacher",
    joinPolicy: "roster_only",
  });
  const scope = {
    organization: classroom.organization,
    classroomId: classroom._id,
  };
  const userId = id();
  const input = {
    rows: [{ email: "s@uark.edu" }, { email: "new@uark.edu" }],
    blackboard: [
      { lmsUsername: "s", studentId: "001" },
      { lmsUsername: "new", studentId: "002" },
    ],
  };
  await Seat.create({
    ...scope,
    email: "s@uark.edu",
    status: "claimed",
    claimedBy: userId,
    createdBy: "teacher",
    updatedBy: "teacher",
  });
  await Enrollment.create({
    ...scope,
    userId,
    role: "member",
    createdBy: "teacher",
    updatedBy: "teacher",
  });
  const execute = (body, preview) => run(classroom, "teacher", body, preview);
  const preview = await execute(input, true);
  assert.equal(await Seat.countDocuments(scope), 1);
  assert.equal(preview.counts.add, 1);
  assert.equal(preview.counts.update, 1);
  await execute({ ...input, digest: preview.digest }, false);
  await assert.rejects(execute({ ...input, digest: preview.digest }, false), {
    statusCode: 409,
  });
  const again = await execute(input, true);
  assert.equal(again.counts.unchanged, 2);
  await execute({ ...input, digest: again.digest }, false);
  await execute({ rows: input.rows }, false);
  const seat = await Seat.findOne({ ...scope, status: "claimed" }).lean();
  assert.equal(seat.studentId, "001");
  assert.equal(String(seat.claimedBy), String(userId));
  assert.equal((await Enrollment.findOne(scope)).lmsUsername, "s");
  assert.equal(await Seat.countDocuments(scope), 2);
  const [status] = await progress(scope, [seat]);
  assert.equal(status.enrolled, true);
  const { semesterSetup } = require("../classroom/semesterSetup");
  const result = await semesterSetup(classroom);
  assert.equal(result.steps.length, 7);
  assert.equal(result.steps[3].done, true);
  assert.equal(result.ready, false);
  classroom.gradingSettings = { defaultChallengePoints: 1 };
  const saved = await semesterSetup(classroom);
  assert.equal(saved.steps[4].done, true);
  assert.equal(saved.steps[4].detail, "1 completion point per new challenge. Default saved.");
});
