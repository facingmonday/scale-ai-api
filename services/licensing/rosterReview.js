const { createHash } = require("node:crypto");
const { parseRosterCsv } = require("./rosterCsv");
const RosterSeat = require("./rosterSeat.model");
const Enrollment = require("../enrollment/enrollment.model");
const SeatPool = require("./seatPool.model");
const fields = [
  "email",
  "studentId",
  "lmsUsername",
  "firstName",
  "lastName",
  "section",
];
const keys = ["studentId", "lmsUsername"];
const fail = (message, statusCode = 400) =>
  Object.assign(new Error(message), { statusCode });
function normalize(row) {
  const values = {};
  for (const key of fields) {
    const raw =
      row?.[key] ??
      row?.[key.replace(/[A-Z]/g, (s) => "_" + s.toLowerCase())] ??
      "";
    if (typeof raw !== "string" && typeof raw !== "number")
      throw fail("Check the roster columns.");
    const value = String(raw).trim();
    if (value.length > 320)
      throw fail("One or more roster fields exceed 320 characters.");
    values[key] = ["email", "lmsUsername"].includes(key)
      ? value.toLowerCase()
      : value;
  }
  values.section ||= String(row?.group || "").trim();
  return values;
}
const { index } = require("../../lib/studentIdentity");
function review(input, seats = [], enrolled = [], available = null) {
  const raw = input.rows ?? parseRosterCsv(input.csv);
  if (!Array.isArray(raw) || !raw.length || raw.length > 10000)
    throw fail("Choose a roster with 1–10,000 rows.");
  if (
    input.blackboard !== undefined &&
    (!Array.isArray(input.blackboard) ||
      !input.blackboard.length ||
      input.blackboard.length > 10000)
  )
    throw fail("Choose a valid Blackboard file.");
  const roster = raw.map(normalize),
    bb = (input.blackboard || []).map(normalize);
  const findBB = index(bb),
    used = new Set();
  const linked = roster.map((row, i) => {
    let problem = "";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(row.email))
      problem = "Invalid or missing email";
    const campus = row.email.endsWith("@uark.edu")
      ? row.email.split("@")[0]
      : "";
    if (bb.length) {
      const candidates = findBB({
        ...row,
        lmsUsername: row.lmsUsername || campus,
      });
      const [match] = candidates;
      if (candidates.size !== 1 || findBB(match).size !== 1)
        problem ||= candidates.size
          ? "Duplicate or conflicting Blackboard identifiers"
          : "No Blackboard match";
      else if (!match.lmsUsername || !match.studentId)
        problem ||= "Missing Blackboard identifier";
      else if (
        keys.some((k) => row[k] && row[k] !== match[k]) ||
        (campus && campus !== match.lmsUsername)
      )
        problem ||= "Identifiers disagree";
      else {
        used.add(match);
        for (const key of [...keys, "firstName", "lastName"])
          row[key] ||= match[key];
      }
    }
    return { ...row, line: i + 2, problem };
  });
  const all = ["email", ...keys],
    findInput = index(linked, all),
    findSeat = index(seats, all),
    findEnrollment = index(enrolled);
  const byMember = new Map(enrolled.map((e) => [String(e.userId), e]));
  const entries = linked.map((row) => {
    const { line, ...values } = row;
    let problem = values.problem;
    delete values.problem;
    const matches = findSeat(values),
      [seat] = matches;
    if (findInput(row).size > 1)
      problem ||= "Duplicate email, username or student ID";
    if (matches.size > 1 || (seat && seat.email !== values.email))
      problem ||= "Identifier belongs to another roster entry";
    if (seat?.status === "invalid") problem ||= "Invalid existing seat";
    const people = findEnrollment(values);
    if (seat?.claimedBy && byMember.has(String(seat.claimedBy)))
      people.add(byMember.get(String(seat.claimedBy)));
    const [person] = people;
    if (
      people.size > 1 ||
      (person &&
        seat?.claimedBy &&
        String(seat.claimedBy) !== String(person.userId))
    )
      problem ||= "Enrollment mismatch";
    for (const key of keys) {
      const ids = new Set(
        [values[key], seat?.[key], person?.[key]].filter(Boolean),
      );
      if (ids.size > 1) problem ||= "Conflicting " + key;
      values[key] ||= seat?.[key] || person?.[key] || "";
    }
    for (const key of fields) values[key] ||= seat?.[key] || "";
    const changed = fields.some((k) => values[k] !== (seat?.[k] || ""));
    const fill = person ? keys.filter((k) => values[k] && !person[k]) : [];
    return {
      line,
      ...values,
      problem,
      warning: !values.studentId ? "Missing student ID" : "",
      action: problem
        ? "review"
        : !seat
          ? "add"
          : changed || fill.length
            ? "update"
            : "unchanged",
      enrollmentId: person?._id,
      fill,
      seatId: seat?._id,
    };
  });
  // Filling missing identifiers can reveal additional collisions. Hold both sides.
  const resolved = index(entries, [...all, "enrollmentId"]);
  for (const entry of entries) {
    const seatsForRow = findSeat(entry);
    if (
      resolved(entry).size > 1 ||
      [...seatsForRow].some((other) => other.email !== entry.email)
    ) {
      entry.problem ||= "Multiple roster rows refer to the same student";
      entry.action = "review";
    }
  }
  const extra = bb.flatMap((row, i) =>
    used.has(row)
      ? []
      : [
          {
            ...row,
            line: i + 2,
            action: "review",
            problem: "Blackboard row without a unique registration match",
          },
        ],
  );
  const rows = [...entries, ...extra];
  const counts = Object.fromEntries(
    ["review", "add", "update", "unchanged"].map((k) => [
      k,
      rows.filter((r) => r.action === k).length,
    ]),
  );
  const needed =
    seats.filter((s) => s.status === "reserved").length + counts.add;
  const shortfall = available === null ? 0 : Math.max(0, needed - available);
  return {
    rows,
    counts,
    available,
    shortfall,
    matched: bb.length ? entries.filter((r) => !r.problem).length : 0,
    digest: createHash("sha256")
      .update(JSON.stringify([rows, available]))
      .digest("hex"),
  };
}
async function run(classroom, actor, input, preview) {
  const scope = {
    classroomId: classroom._id,
    organization: classroom.organization,
  };
  const availability =
    classroom.billingMode === "teacher_paid_roster"
      ? (await SeatPool.getOrgSeatAvailability(scope.organization))
          .floatingAvailable
      : null;
  async function execute(session) {
    // Serialize imports even if two different addresses compete for the same ID.
    if (session)
      await require("../classroom/classroom.model").collection.updateOne(
        { _id: classroom._id, organization: scope.organization },
        { $inc: { rosterRevision: 1 } },
        { session },
      );
    const seats = await RosterSeat.find({
      ...scope,
      status: { $ne: "revoked" },
    })
      .session(session)
      .lean();
    const enrolled = await Enrollment.find({
      ...scope,
      role: "member",
      isRemoved: false,
    })
      .select("studentId lmsUsername userId")
      .session(session)
      .lean();
    const result = review(input, seats, enrolled, availability);
    const current = await require("../classroom/classroom.model")
      .findOne({ _id: classroom._id, organization: classroom.organization })
      .session(session);
    if (!current) throw fail("Classroom not found", 404);
    require("./enrollmentWindow").roster(current, result.rows);
    if (require("./enrollmentWindow").expired(current)) {
      for (const row of result.rows.filter((row) => row.seatId && !row.problem)) {
        const seat = seats.find((s) => String(s._id) === String(row.seatId));
        if (
          !seat ||
          row.email !== seat.email ||
          (row.studentId && seat.studentId && row.studentId !== seat.studentId)
        )
          throw fail("A reserved place cannot be reassigned after enrollment ends.", 403);
      }
    }
    if (preview) return result;
    if ((input.digest || input.blackboard) && result.digest !== input.digest)
      throw fail("Roster changed. Review again before importing.", 409);
    const writes = [],
      updates = [];
    for (const row of result.rows) {
      if (row.problem || row.action === "unchanged") continue;
      const values = Object.fromEntries(
        fields.filter((k) => row[k]).map((k) => [k, row[k]]),
      );
      const set = { ...values, ...scope, updatedBy: actor };
      if (row.seatId)
        writes.push({
          updateOne: {
            filter: { ...scope, _id: row.seatId },
            update: { $set: set },
          },
        });
      else
        writes.push({
          insertOne: {
            document: { ...set, createdBy: actor, status: "reserved" },
          },
        });
      if (row.fill.length)
        updates.push({
          updateOne: {
            filter: { ...scope, _id: row.enrollmentId },
            update: {
              $set: {
                ...Object.fromEntries(row.fill.map((k) => [k, row[k]])),
                updatedBy: actor,
              },
            },
          },
        });
    }
    if (writes.length) await RosterSeat.bulkWrite(writes, { session });
    if (updates.length) await Enrollment.bulkWrite(updates, { session });
    await require("../classroom/classroom.model").updateOne(
      { _id: classroom._id, organization: scope.organization },
      { $set: { rosterReviewCount: result.counts.review } },
      { session },
    );
    const valid = result.rows.filter((r) => !r.problem);
    const rows = await RosterSeat.find({
      ...scope,
      status: { $ne: "revoked" },
      email: { $in: valid.map((r) => r.email) },
    })
      .session(session)
      .lean();
    return {
      imported: valid.length,
      invalid: result.counts.review,
      invalidRows: result.rows.filter((r) => r.problem),
      rows,
      counts: result.counts,
    };
  }
  return preview ? execute(null) : RosterSeat.db.transaction(execute);
}
async function progress(scope, seats) {
  const enrolled = await Enrollment.find({
    ...scope,
    role: "member",
    isRemoved: false,
  })
    .select("userId studentId lmsUsername")
    .lean();
  const find = index(enrolled),
    byMember = new Map(enrolled.map((e) => [String(e.userId), e]));
  const [profiles, submissions] = await Promise.all([
    require("../profile/profile.model").distinct("userId", scope),
    require("../decision/decision.model").distinct("userId", {
      ...scope,
      ...require("../decision/completion").submittedQuery,
    }),
  ]);
  const stores = new Set(profiles.map(String)),
    submitted = new Set(submissions.map(String));
  return seats.map((seat) => {
    const matches = find(seat);
    const person = seat.claimedBy
      ? byMember.get(String(seat.claimedBy))
      : matches.size === 1
        ? [...matches][0]
        : null;
    const id = String(person?.userId);
    return {
      ...seat,
      enrolled: !!person,
      storeCreated: stores.has(id),
      submitted: submitted.has(id),
    };
  });
}
module.exports = { review, run, progress };
