import {
  calculationLabels,
  formatMetricValue,
  rankingLabel,
} from "../../utils/formatMetric";
import type {
  ClassDashboard,
  LeaderboardCategory,
  LeaderboardEntry,
  StudentDashboardResponse,
  StudentLeaderboardEntry,
} from "../../types/dashboard";

type LeaderboardSnapshotProps =
  | { variant: "teacher"; dashboard: ClassDashboard | null }
  | { variant: "student"; dashboard: StudentDashboardResponse };

function teacherCategories(
  dashboard: ClassDashboard | null
): LeaderboardCategory[] {
  if (dashboard?.leaderboards?.length) return dashboard.leaderboards;
  if (!dashboard?.leaderboardMetric) return [];
  return [
    {
      metric: dashboard.leaderboardMetric,
      direction: dashboard.leaderboardMetric.leaderboardSortDirection ?? "desc",
      entries: dashboard.leaderboardTop10 || [],
    },
  ];
}

function LeaderboardSnapshot(props: LeaderboardSnapshotProps) {
  const student = props.variant === "student";
  const categories =
    props.variant === "student"
      ? (props.dashboard.leaderboards ?? [])
      : teacherCategories(props.dashboard);
  if (student && !categories.length) return null;

  return (
    <section className="w-full" aria-labelledby="leaderboard-heading">
      <div className="mb-4">
        <h2 id="leaderboard-heading" className="heading-lg">
          {student ? "Classroom Leaderboard" : "Leaderboard"}
        </h2>
        <p className="text-text-secondary text-sm mt-1">
          {student
            ? "Top five stores for each metric across released challenges."
            : "Rankings include all calculated challenge results, including unreleased results."}
        </p>
      </div>

      {!categories.length ? (
        <div className="card">
          <p className="text-text-secondary text-sm">
            No leaderboard data is configured for this classroom.
          </p>
        </div>
      ) : (
        <div className="!grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {categories.map((category) => {
            const { metric, direction } = category;
            const calculation =
              metric.aggregation === "none"
                ? "last"
                : (metric.aggregation ?? "sum");
            const rows: (LeaderboardEntry | StudentLeaderboardEntry)[] =
              category.entries.slice(0, 5);
            if ("ownEntry" in category && category.ownEntry)
              rows.push(category.ownEntry);
            return (
              <article key={metric.key} className="card min-w-0 !p-4 sm:!p-5">
                <h3 className="heading-md [overflow-wrap:anywhere]">
                  {metric.label}
                </h3>
                <p className="text-text-secondary text-xs mt-1 mb-3">
                  {calculationLabels[calculation]} · {rankingLabel(direction)}
                </p>
                {!rows.length ? (
                  <p className="text-text-secondary text-sm py-4">
                    {student ? "No released scores yet." : "No scores yet."}
                  </p>
                ) : (
                  <ol className="space-y-1">
                    {rows.map((entry, index) => {
                      const self = "isSelf" in entry && entry.isSelf;
                      const tied =
                        entry.isTied ??
                        rows.some(
                          (other) =>
                            other !== entry &&
                            other.metricTotal === entry.metricTotal
                        );
                      return (
                        <li
                          key={index}
                          className={`!grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-lg px-2 py-2 text-sm ${
                            self
                              ? "bg-brand-teal/10 text-text-primary ring-1 ring-brand-teal"
                              : ""
                          }`}
                        >
                          <span className="min-w-6 tabular-nums">
                            {tied ? "T-" : ""}
                            {entry.rank ?? index + 1}.
                          </span>
                          <span className="min-w-0 [overflow-wrap:anywhere] font-medium">
                            {entry.profileName}
                            {self && <strong> (You)</strong>}
                          </span>
                          <span className="max-w-32 [overflow-wrap:anywhere] font-semibold tabular-nums text-right">
                            {formatMetricValue(entry.metricTotal, {
                              format: metric.format,
                              dataType: "number",
                            })}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default LeaderboardSnapshot;
