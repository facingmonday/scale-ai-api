function integer(name, fallback, min = 1, max = 1000000) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

module.exports = {
  enabled: () => process.env.TEACHER_ASSISTANT_ENABLED === "true",
  model: () => process.env.TEACHER_ASSISTANT_MODEL || "gpt-6-astra",
  concurrency: () => integer("TEACHER_ASSISTANT_CONCURRENCY", 2, 1, 10),
  maxDurationMs: () =>
    integer("TEACHER_ASSISTANT_MAX_SECONDS", 1200, 60, 7200) * 1000,
  maxToolCalls: () => integer("TEACHER_ASSISTANT_MAX_TOOL_CALLS", 40, 1, 80),
  pollMs: 3000,
  leaseMs: 120000,
  maxPromptLength: 8000,
};
