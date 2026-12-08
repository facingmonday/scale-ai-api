import { CheckCircle2, Clock3, MinusCircle, XCircle } from "lucide-react";
import type { Completion } from "@/types/completion";

export const completionLabels = {
  UPCOMING: "Upcoming",
  PENDING: "Not yet submitted",
  OVERDUE: "Overdue",
  COMPLETED: "Completed",
  NOT_COMPLETED: "Not completed",
  NOT_APPLICABLE: "Not applicable",
};

const colors = {
  UPCOMING: "bg-ui-muted text-text-secondary",
  PENDING: "bg-amber-100 text-amber-900",
  OVERDUE: "bg-orange-100 text-orange-900",
  COMPLETED: "bg-emerald-100 text-emerald-900",
  NOT_COMPLETED: "bg-rose-100 text-rose-900",
  NOT_APPLICABLE: "bg-ui-muted text-text-secondary",
};

export function CompletionBadge({ data }: { data?: Completion | null }) {
  const status = data?.completionStatus;
  if (!status) return null;
  const Icon =
    status === "COMPLETED"
      ? CheckCircle2
      : status === "NOT_COMPLETED"
        ? XCircle
        : status === "NOT_APPLICABLE"
          ? MinusCircle
          : Clock3;
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs font-semibold ${colors[status]}`}
    >
      <Icon size={14} aria-hidden />
      {completionLabels[status]}
    </span>
  );
}

const sources: Record<string, string> = {
  DEFAULTS: "SCALE used default decisions.",
  FORWARDED_PREVIOUS: "SCALE carried forward your previous decisions.",
  AI: "SCALE generated decisions using AI.",
  AI_FALLBACK: "SCALE used an automatic fallback decision.",
};

export function StudentCompletion({
  data,
  method,
}: {
  data?: Completion | null;
  method?: string;
}) {
  if (!data?.completionStatus) return null;
  const status = data.completionStatus;
  const message =
    status === "COMPLETED" && data.studentSubmittedAt
      ? `You submitted this assignment on ${new Date(data.studentSubmittedAt).toLocaleString()}.`
      : status === "NOT_COMPLETED"
        ? `You did not submit before submissions closed. ${sources[method || data.generationMethod || ""] || ""}`
        : status === "OVERDUE"
          ? "The deadline has passed. You can still submit."
          : "";
  return (
    <span className="my-2 flex flex-wrap items-center gap-2 text-sm">
      <CompletionBadge data={data} />
      {message && <span className="text-text-secondary">{message}</span>}
    </span>
  );
}

export function CompletionFilter({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <select
      aria-label="Filter by completion"
      className="rounded-lg border border-ui-border bg-ui-surface px-3 py-2 text-sm text-text-primary"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">All completion statuses</option>
      {Object.entries(completionLabels).map(([key, label]) => (
        <option key={key} value={key}>
          {label}
        </option>
      ))}
    </select>
  );
}
