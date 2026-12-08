import { classroomTimezone } from "../utils/challengeCalendar";

type DateValue = string | Date | null;
type Schedule = {
  dueAt?: DateValue;
  submissionDeadlineAt?: DateValue;
  closeSubmissionsAt?: DateValue;
};
export type DueOrder = "asc" | "desc";

export function dueAt(c: Schedule) {
  const value = c.dueAt || c.submissionDeadlineAt || c.closeSubmissionsAt;
  return value && Number.isFinite(new Date(value).getTime()) ? value : null;
}

// Date tables reuse the same formatters across columns, filters and rows.
const formats = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string | undefined, style: "key" | "short" | "full") {
  const key = JSON.stringify([zone, style]);
  const existing = formats.get(key);
  if (existing) return existing;
  const timeZone = classroomTimezone(zone);
  const format =
    style === "key"
      ? new Intl.DateTimeFormat("sv-SE", {
          timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        })
      : new Intl.DateTimeFormat("en-US", {
          timeZone,
          month: "short",
          day: "numeric",
          year: "numeric",
          ...(style === "full"
            ? ({
                weekday: "short",
                hour: "numeric",
                minute: "2-digit",
                timeZoneName: "short",
              } as const)
            : {}),
        });
  formats.set(key, format);
  return format;
}

export function dueKey(c: Schedule, zone?: string) {
  const date = dueAt(c);
  return date ? formatter(zone, "key").format(new Date(date)) : "none";
}

export function byDue(order: DueOrder) {
  return (a: Schedule, b: Schedule) => {
    const x = dueAt(a),
      y = dueAt(b);
    if (!x || !y) return Number(!x) - Number(!y);
    return (
      (order === "desc" ? -1 : 1) *
      (new Date(x).getTime() - new Date(y).getTime())
    );
  };
}

export function dueLabel(c: Schedule, zone?: string, detailed = false) {
  const value = dueAt(c);
  if (!value) return "No due date set";
  return (
    "Due " +
    formatter(zone, detailed ? "full" : "short").format(new Date(value))
  );
}

export function DueDate({
  challenge,
  zone,
  detailed,
}: {
  challenge: Schedule;
  zone?: string;
  detailed?: boolean;
}) {
  return (
    <span className="block text-base font-bold text-text-brand">
      {dueLabel(challenge, zone, detailed)}
    </span>
  );
}

export function DueSort({
  value,
  onChange,
}: {
  value: DueOrder;
  onChange: (value: DueOrder) => void;
}) {
  return (
    <label className="block text-sm font-medium">
      Due date order
      <select
        className="input mt-1 w-full"
        value={value}
        onChange={(e) => onChange(e.target.value === "desc" ? "desc" : "asc")}
      >
        <option value="asc">Earliest first</option>
        <option value="desc">Latest first</option>
      </select>
    </label>
  );
}

export function DueFilter({
  challenges,
  zone,
  value,
  onChange,
}: {
  challenges: Schedule[];
  zone?: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const dates = new Map(
    challenges.map((c) => [dueKey(c, zone), dueLabel(c, zone)]),
  );
  if (value && !dates.has(value))
    dates.set(value, value === "none" ? "No due date set" : value);
  return (
    <label className="block text-sm font-medium">
      Due date
      <select
        className="input mt-1 w-full"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">All due dates</option>
        {[...dates].map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
