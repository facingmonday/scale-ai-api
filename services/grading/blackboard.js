const { createHash } = require("node:crypto");
const {
  parseFilters,
  loadContext,
  loadRows,
  BATCH_SIZE,
  fail,
} = require("./grading.service");
// parseTable rejects formula-like input before quoting the original values.
const line = (row) =>
  row
    .map((value) => '"' + String(value).replaceAll('"', '""') + '"')
    .join(",") + "\r\n";
const { index } = require("../../lib/studentIdentity");

function parseTable(table, mapping) {
  if (
    !Array.isArray(table) ||
    table.length < 2 ||
    table.length > 10001 ||
    !Array.isArray(mapping) ||
    !mapping.length ||
    mapping.length > 1000
  )
    throw fail("Choose a Blackboard gradebook and map at least one challenge.");
  const [header, ...rows] = table;
  if (
    !Array.isArray(header) ||
    header.length > 1001 ||
    header.length * table.length > 1200000 ||
    table.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== header.length ||
        row.some(
          (v) =>
            typeof v !== "string" ||
            (/^[\s\uFEFF]*[=+@\-＝＋＠－]/u.test(v) &&
              !/^-\d+(\.\d+)?$/.test(v)),
        ),
    )
  )
    throw fail(
      "Check for uneven rows or formula-like cells. Use an original Blackboard download.",
    );
  const names = header.map((s) => s.toLowerCase().trim());
  const username = names.indexOf("username"),
    student = names.indexOf("student id");
  if (
    username < 0 ||
    names.lastIndexOf("username") !== username ||
    names.lastIndexOf("student id") !== student
  )
    throw fail(
      "A unique Username column is required. Check for duplicate headers.",
    );
  const ids = header.map((h) => h.match(/\|\s*(\d+)\s*$/)?.[1]);
  const seen = new Set(),
    targets = new Set();
  for (const entry of mapping) {
    const col = entry?.column;
    if (
      typeof entry?.challengeId !== "string" ||
      !/^[a-f0-9]{24}$/.test(entry.challengeId) ||
      !Number.isInteger(col) ||
      !ids[col] ||
      ids.filter((id) => id === ids[col]).length !== 1 ||
      targets.has(col) ||
      seen.has(entry.challengeId)
    )
      throw fail(
        "Choose unique existing Blackboard score columns and challenges.",
      );
    targets.add(col);
    seen.add(entry.challengeId);
  }
  const identities = rows.map((row) => ({
    studentId: row[student]?.trim() || "",
    lmsUsername: row[username].trim().toLowerCase(),
  }));
  return { header, rows, identities };
}

async function prepareBlackboard(options, input) {
  const { table, mapping } = input;
  const { header, rows, identities } = parseTable(table, mapping);
  const context = await loadContext({
    ...options,
    filters: parseFilters({ challengeIds: mapping.map((m) => m.challengeId) }),
  });
  const columns = context.challenges.map((c) => {
    const { column } = mapping.find((m) => m.challengeId === String(c._id));
    const max = header[column].match(/\[Total Pts:\s*([\d.]+)\s+Score\]/i);
    if (!max || c.grading?.pointsPossible !== Number(max[1]))
      throw fail(
        "Use a score column with the same maximum points as each graded SCALE challenge.",
      );
    return column;
  });
  const roster = context.roster.map((s) => ({
    ...s,
    studentId: s.studentNumber,
    lmsUsername: s.lmsUsername?.toLowerCase(),
  }));
  const find = index(roster),
    findFile = index(identities),
    assigned = new Map(),
    issues = [],
    changes = [];
  for (const [i, identity] of identities.entries()) {
    const matches = find(identity),
      [person] = matches;
    let reason;
    if (!identity.lmsUsername) reason = "Missing Blackboard username";
    else if (findFile(identity).size > 1) reason = "Duplicate in Blackboard";
    else if (!matches.size) reason = "No active SCALE enrollment";
    else if (
      matches.size !== 1 ||
      find(person).size !== 1 ||
      findFile(person).size !== 1 ||
      (identity.studentId &&
        person.studentId &&
        identity.studentId !== person.studentId) ||
      (person.lmsUsername && person.lmsUsername !== identity.lmsUsername)
    )
      reason = "Conflicting identifiers";
    if (reason)
      issues.push({ line: i + 2, name: identity.lmsUsername, reason });
    else assigned.set(person.userId, i);
  }
  const matched = roster
    .filter((s) => assigned.has(s.userId))
    .sort((a, b) => assigned.get(a.userId) - assigned.get(b.userId));
  for (const student of roster)
    if (!assigned.has(student.userId))
      issues.push({ name: student.name, reason: "No unique Blackboard match" });
  // Work in batches and keep only the actual proposed edits.
  for (let offset = 0; offset < matched.length; offset += BATCH_SIZE) {
    const batch = await loadRows(
      context,
      matched.slice(offset, offset + BATCH_SIZE),
    );
    for (const student of batch) {
      const i = assigned.get(student.userId);
      student.cells.forEach((cell, j) => {
        const col = columns[j],
          previous = rows[i][col],
          score = cell.effectivePoints;
        if (!cell.includedInTotal || score === null || !Number.isFinite(score))
          return;
        if (previous.trim() !== "" && Number(previous) === score) return;
        changes.push({ line: i + 2, column: col, previous, score });
      });
    }
  }
  issues.sort(
    (a, b) =>
      (a.line || Infinity) - (b.line || Infinity) ||
      a.name.localeCompare(b.name),
  );
  const digest = createHash("sha256")
    .update(
      JSON.stringify([options.classroomId, table, mapping, changes, issues]),
    )
    .digest("hex");
  return { matched: matched.length, issues, changes, digest };
}
function download(table, review, digest) {
  if (digest !== review.digest)
    throw fail("The gradebook changed. Preview it again.", 409);
  const copy = table.map((row) => row.slice());
  for (const edit of review.changes)
    copy[edit.line - 1][edit.column] = edit.score;
  return "\uFEFF" + copy.map(line).join("");
}
module.exports = { prepareBlackboard, download, parseTable };
