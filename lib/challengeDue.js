const dueAt = (c) => c.submissionDeadlineAt || c.closeSubmissionsAt || null;

function classroomZone(classroom) {
  const zone = classroom?.automationSettings?.timezone || "America/Chicago";
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions()
      .timeZone;
  } catch {
    return "America/Chicago";
  }
}

function dueDayFormatter(timeZone) {
  const format = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (value) => (value ? format.format(new Date(value)) : "");
}

function selectByDueDate(challenges, filters, zone) {
  const day = dueDayFormatter(zone);
  const sign = filters.dueOrder === "desc" ? -1 : 1;
  return challenges
    .filter(
      (c) => !filters.dueDate || (day(dueAt(c)) || "none") === filters.dueDate,
    )
    .sort((a, b) => {
      const x = dueAt(a),
        y = dueAt(b);
      if (!x || !y) return Number(!x) - Number(!y);
      return sign * (new Date(x) - new Date(y));
    });
}

module.exports = { dueAt, classroomZone, dueDayFormatter, selectByDueDate };
