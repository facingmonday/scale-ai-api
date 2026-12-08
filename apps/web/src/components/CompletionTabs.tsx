import type { Completion } from "../types/completion";

export type Group = "all" | "missed" | "outstanding" | "completed";
export function matchesGroup(
  status: Completion["completionStatus"],
  group: Group,
) {
  if (group === "all") return true;
  if (group === "missed") return status === "NOT_COMPLETED";
  if (group === "outstanding")
    return status === "PENDING" || status === "OVERDUE";
  return status === "COMPLETED";
}
export function CompletionTabs({
  statuses,
  group,
  onChange,
  unit = "challenges",
}: {
  statuses: Completion["completionStatus"][];
  group: Group;
  onChange: (group: Group) => void;
  unit?: string;
}) {
  const options: [Group, string][] = [
    ["all", "All"],
    ["missed", "Not completed"],
    ["outstanding", "Still open"],
    ["completed", "Completed"],
  ];
  return (
    <div
      role="group"
      aria-label={`Filter ${unit} by completion`}
      className="flex flex-wrap gap-2"
    >
      {options.map(([key, label]) => {
        const count = statuses.filter((s) => matchesGroup(s, key)).length;
        const tone =
          key === "missed" && count
            ? "bg-rose-100 text-rose-900"
            : key === "outstanding" && count
              ? "bg-amber-100 text-amber-900"
              : key === "completed"
                ? "bg-emerald-100 text-emerald-900"
                : "bg-ui-muted text-text-primary";
        return (
          <button
            type="button"
            key={key}
            aria-pressed={group === key}
            onClick={() => onChange(key)}
            className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors ${tone} ${group === key ? "ring-2 ring-current ring-offset-2 ring-offset-ui-surface" : "hover:underline"}`}
          >
            {label} <strong className="ml-1 tabular-nums">{count}</strong>
          </button>
        );
      })}
    </div>
  );
}
