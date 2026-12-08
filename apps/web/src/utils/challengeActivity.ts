import type { ChallengeActivityReport } from "../services/challengeActivity";
import { aggregateStudentMetrics } from "./aggregateStudentMetrics";

export function currentLedgerMetrics(
  report: ChallengeActivityReport,
): Record<string, unknown> {
  const { entries, initial } = report.ledger;
  if (!entries.length) return initial?.metrics || {};
  const metrics = aggregateStudentMetrics(entries, report.metricDefinitions);
  for (const definition of report.metricDefinitions) {
    if (
      metrics[definition.key] === undefined &&
      ["last", "none"].includes(definition.aggregation)
    ) {
      const initialValue = initial?.metrics[definition.key];
      if (initialValue !== undefined && initialValue !== null)
        metrics[definition.key] = initialValue;
    }
  }
  return metrics;
}
export function activityTime(
  value: string | null | undefined,
  timezone: string,
): string {
  if (!value || !Number.isFinite(new Date(value).getTime()))
    return "Not recorded";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}
export function answerValue(value: unknown): string {
  if (value === undefined || value === null) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
