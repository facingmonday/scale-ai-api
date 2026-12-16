const RECOVERY_QUERY_MAX_TIME_MS = 5_000;

function activeRecoveryFilter() {
  return {
    dryRun: false,
    $or: [
      { status: { $in: ["pending", "running"] } },
      { dispatchReserved: true },
    ],
  };
}

function dispatchRecoveryFilter({ replacement = false } = {}) {
  return {
    ...activeRecoveryFilter(),
    purpose: replacement ? "replacement" : { $ne: "replacement" },
    ...(!replacement && { simulationMode: { $in: ["direct", "batch"] } }),
  };
}

// The status branch already has an index. Index the other $or branch so MongoDB
// can combine both index scans instead of scanning all historical job payloads.
// Only live reservations need entries in this additional index.
const dispatchRecoveryIndex = {
  key: { dispatchReserved: 1 },
  options: {
    name: "simulation_dispatch_recovery",
    partialFilterExpression: { dispatchReserved: true },
  },
};

module.exports = {
  dispatchRecoveryFilter,
  dispatchRecoveryIndex,
  RECOVERY_QUERY_MAX_TIME_MS,
};
