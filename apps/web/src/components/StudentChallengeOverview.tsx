import { DueDate, DueSort, byDue, type DueOrder } from "./DueDate";
import { CompletionTabs, matchesGroup, type Group } from "./CompletionTabs";
import { CompletionBadge } from "./CompletionBadge";
import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Clock3,
  PenLine,
  RefreshCw,
  Search,
  SkipForward,
} from "lucide-react";
import { Link } from "react-router-dom";
import StudentProfileView from "./StudentProfileView";
import StudentActivity from "./StudentActivity";
import MetricsKpiRow from "./Metrics/MetricsKpiRow";
import {
  getChallengeActivity,
  getChallengeActivityDetail,
  PARTICIPATION_LABELS,
  type ChallengeActivityReport,
  type ChallengeActivityRow,
  type ChallengeActivityDetail,
  type ParticipationStatus,
} from "../services/challengeActivity";
import {
  activityTime,
  answerValue,
  currentLedgerMetrics,
} from "../utils/challengeActivity";

type Props = {
  classroomId: string;
  studentId: string;
  profileRefreshKey?: number;
};
type DetailState = { data?: ChallengeActivityDetail; error?: string };
const grid = "student-activity-columns";

function MethodBadge({ row }: { row: ChallengeActivityRow }) {
  const Icon =
    row.status === "MANUAL"
      ? PenLine
      : row.status === "SKIPPED"
        ? SkipForward
        : Clock3;
  const color =
    row.status === "MANUAL"
      ? "badge-success"
      : ["DEFAULTS", "AI_FALLBACK"].includes(row.status)
        ? "badge-warning"
        : "badge-muted";
  return (
    <span className={`${color} inline-flex items-center gap-1.5 text-xs`}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {row.label}
      {row.inferred && " · inferred"}
    </span>
  );
}

function Details({
  detail,
  timezone,
}: {
  detail: ChallengeActivityDetail;
  timezone: string;
}) {
  return (
    <div className="border-t border-ui-border bg-ui-muted/40 p-5 text-sm space-y-5">
      {detail.explanation && (
        <p className="text-text-secondary">{detail.explanation}</p>
      )}
      <div className="student-activity-details">
        <div className="min-w-0">
          <h4 className="font-semibold mb-3">Saved decisions and answers</h4>
          {detail.answers.length ? (
            <div className="overflow-x-auto rounded-lg border border-ui-border">
              <table className="w-full text-left text-sm">
                <thead className="bg-ui-muted">
                  <tr>
                    <th className="p-3">Decision / question</th>
                    <th className="p-3">Saved value</th>
                    <th className="p-3">
                      {detail.defaultsSource === "captured"
                        ? "Defaults at save"
                        : "Current defaults"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {detail.answers.map((answer) => (
                    <tr
                      className="border-t border-ui-border"
                      key={`${answer.scope}:${answer.key}`}
                    >
                      <th scope="row" className="p-3 font-medium break-words">
                        {answer.label}
                        <span className="block text-xs text-text-muted font-normal">
                          {answer.scope === "challenge"
                            ? "Challenge answer"
                            : "Decision"}
                        </span>
                      </th>
                      <td className="p-3 break-words">
                        {answerValue(answer.value)}
                      </td>
                      <td className="p-3 break-words text-text-muted">
                        {answerValue(answer.defaultValue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-text-muted">
              {detail.status === "SKIPPED"
                ? "No decisions applied."
                : "No saved answers recorded."}
            </p>
          )}
          {detail.answers.length > 0 && detail.defaultsSource === "current" && (
            <p className="mt-2 text-xs text-text-muted">
              Historical defaults were not captured. This comparison uses the
              current definitions.
            </p>
          )}
          <h4 className="font-semibold mt-5 mb-2">Challenge description</h4>
          <p className="whitespace-pre-wrap break-words text-text-secondary">
            {detail.description || "No description provided."}
          </p>
          {detail.resultNarrative && (
            <>
              <h4 className="font-semibold mt-5 mb-2">Result summary</h4>
              <p className="whitespace-pre-wrap break-words text-text-secondary">
                {detail.resultNarrative}
              </p>
            </>
          )}
        </div>
        <div>
          <h4 className="font-semibold mb-3">Activity timeline</h4>
          {!detail.timeline.length && (
            <p className="text-text-muted">
              No activity was recorded for this challenge.
            </p>
          )}
          <ol className="border-l-2 border-brand-blue/20 ml-1 space-y-4 pl-4">
            {detail.timeline.map((event) => (
              <li key={event.id}>
                <p className="font-medium">
                  {event.title}
                  {event.method
                    ? ` · ${PARTICIPATION_LABELS[event.method as ParticipationStatus] || event.method}`
                    : ""}
                </p>
                <p className="text-text-muted text-xs mt-1">
                  {activityTime(event.at, timezone)}
                  {event.source
                    ? ` · ${event.source.replaceAll("_", " ")}`
                    : ""}
                </p>
              </li>
            ))}
          </ol>
          {detail.hasOlderActivity && (
            <p className="mt-3 text-xs text-text-muted">
              More history is available in the activity log below.
            </p>
          )}
          <dl className="mt-5 space-y-2 text-text-muted">
            <div>
              <dt className="inline">Last recorded view: </dt>
              <dd className="inline">
                {activityTime(detail.lastViewedAt, timezone)}
              </dd>
            </div>
            <div>
              <dt className="inline">Recorded submissions / updates: </dt>
              <dd className="inline">{detail.recordedSubmissionCount}</dd>
            </div>
            <div>
              <dt className="inline">Decision created: </dt>
              <dd className="inline">
                {activityTime(detail.decisionCreatedAt, timezone)}
              </dd>
            </div>
            <div>
              <dt className="inline">Challenge opened: </dt>
              <dd className="inline">
                {activityTime(detail.openedAt, timezone)}
              </dd>
            </div>
            <div>
              <dt className="inline">Submissions closed: </dt>
              <dd className="inline">
                {activityTime(detail.closedAt, timezone)}
              </dd>
            </div>
            <div>
              <dt className="inline">Scheduled opening: </dt>
              <dd className="inline">
                {detail.scheduledOpenAt
                  ? activityTime(detail.scheduledOpenAt, timezone)
                  : "Not scheduled"}
              </dd>
            </div>
            <div>
              <dt className="inline">Scheduled submission close: </dt>
              <dd className="inline">
                {detail.scheduledCloseAt
                  ? activityTime(detail.scheduledCloseAt, timezone)
                  : "Not scheduled"}
              </dd>
            </div>
          </dl>
        </div>
      </div>
      <div className="flex flex-wrap justify-between gap-3 border-t border-ui-border pt-4 text-xs text-text-muted">
        <p>
          Published: Yes · Submissions:{" "}
          {detail.lifecycle === "Open" ? "Open" : "Closed"} · Outcome:{" "}
          {detail.outcomeSet ? "Set" : "Not set"} · Processing:{" "}
          {detail.processingStatus || "Not started"} · Feedback:{" "}
          {detail.feedbackReleased ? "Released" : "Unreleased"}
        </p>
        <div className="flex gap-4">
          {detail.decisionId && (
            <Link
              className="text-brand-blue underline"
              to={`/decisions/${detail.decisionId}`}
            >
              View full decision
            </Link>
          )}
          {detail.ledgerId && (
            <Link
              className="text-brand-blue underline"
              to={`/challenges/${detail.challengeId}/ledger-entries/${detail.ledgerId}`}
            >
              View result
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

export function ChallengeActivityTable({
  report,
  loadDetail,
}: {
  report: ChallengeActivityReport;
  loadDetail: (
    id: string,
    signal: AbortSignal,
  ) => Promise<ChallengeActivityDetail>;
}) {
  const [order, setOrder] = useState<DueOrder>("asc");
  const [search, setSearch] = useState("");
  const [completionFilter, setCompletionFilter] = useState<Group>("all");
  const [filter, setFilter] = useState<ParticipationStatus | "ALL">("ALL");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [details, setDetails] = useState<Record<string, DetailState>>({});
  const controllers = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const requests = controllers.current;
    return () => {
      requests.forEach((request) => request.abort());
      requests.clear();
    };
  }, []);
  const fetchDetail = (id: string) => {
    if (controllers.current.has(id)) return;
    const controller = new AbortController();
    controllers.current.set(id, controller);
    setDetails((current) => ({ ...current, [id]: {} }));
    loadDetail(id, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setDetails((current) => ({ ...current, [id]: { data } }));
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setDetails((current) => ({
            ...current,
            [id]: { error: "Details could not be loaded." },
          }));
      })
      .finally(() => {
        controllers.current.delete(id);
      });
  };
  const rows = report.rows
    .filter(
      (row) =>
        matchesGroup(row.completionStatus, completionFilter) &&
        (filter === "ALL" || row.status === filter) &&
        row.title.toLowerCase().includes(search.trim().toLowerCase()),
    )
    .sort(byDue(order));
  return (
    <section
      className="card student-activity-panel"
      aria-label="Challenge activity"
    >
      <h2 className="heading-lg">
        Challenge activity{" "}
        <span className="badge-info ml-2 text-sm">{report.summary.total}</span>
      </h2>
      <p className="text-sm text-text-muted mt-1">
        Only work submitted by this student counts as completed.
      </p>
      <div className="my-5">
        <CompletionTabs
          statuses={report.rows.map((r) => r.completionStatus)}
          group={completionFilter}
          onChange={(value) => {
            setCompletionFilter(value);
            setFilter("ALL");
            setSearch("");
          }}
        />
      </div>
      <div className="flex flex-wrap gap-3 items-center mb-3">
        <label className="relative flex items-center">
          <Search
            className="absolute left-3 size-4 text-text-muted"
            aria-hidden
          />
          <span className="sr-only">Search challenges</span>
          <input
            className="input pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search challenges"
          />
        </label>
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label="Filter challenge activity"
        >
          <span className="self-center text-xs text-text-muted">
            Decision source
          </span>
          <button
            type="button"
            className={
              filter === "ALL" ? "btn-teal text-xs" : "btn-outline text-xs"
            }
            aria-pressed={filter === "ALL"}
            onClick={() => setFilter("ALL")}
          >
            All sources
          </button>
          {(Object.keys(PARTICIPATION_LABELS) as ParticipationStatus[])
            .filter((key) => report.summary.counts[key] > 0)
            .map((key) => (
              <button
                type="button"
                key={key}
                className={
                  filter === key ? "btn-teal text-xs" : "btn-outline text-xs"
                }
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                {PARTICIPATION_LABELS[key]} {report.summary.counts[key]}
              </button>
            ))}
        </div>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-2 mb-3">
        <DueSort value={order} onChange={setOrder} />
        <span className="text-xs text-text-muted">
          All times {report.timezone}
        </span>
      </div>
      <div className="rounded-xl border border-ui-border overflow-hidden">
        <div
          className={`${grid} student-activity-header bg-ui-muted px-5 py-3 text-xs font-semibold text-text-secondary`}
          aria-hidden="true"
        >
          {[
            "Challenge",
            "Decision method",
            "Due date",
            "Submissions closed",
            "Student activity",
            "Decision summary",
          ].map((label) => (
            <div key={label}>{label}</div>
          ))}
        </div>
        {rows.map((row) => {
          const open = expanded.has(row.challengeId),
            detail = details[row.challengeId];
          return (
            <article
              className={`border-t border-ui-border first:border-t-0 ${row.status === "SKIPPED" ? "bg-ui-muted/40" : ""}`}
              key={row.challengeId}
            >
              <button
                type="button"
                aria-expanded={open}
                aria-controls={`challenge-details-${row.challengeId}`}
                className={`${grid} student-activity-row w-full text-left text-sm hover:bg-ui-muted focus-visible:outline-2 focus-visible:outline-brand-blue focus-visible:-outline-offset-2`}
                onClick={() => {
                  setExpanded((current) => {
                    const next = new Set(current);
                    if (open) next.delete(row.challengeId);
                    else next.add(row.challengeId);
                    return next;
                  });
                  if (!open && !detail?.data) fetchDetail(row.challengeId);
                }}
              >
                <div className="col-span-2 xl:col-span-1 flex gap-2 min-w-0">
                  {open ? (
                    <ChevronDown
                      className="size-4 shrink-0 mt-0.5"
                      aria-hidden
                    />
                  ) : (
                    <ChevronRight
                      className="size-4 shrink-0 mt-0.5"
                      aria-hidden
                    />
                  )}
                  <div>
                    <h3 className="font-semibold break-words">{row.title}</h3>
                    <CompletionBadge data={row} />
                    <p className="text-xs text-text-muted mt-1">
                      {row.lifecycle}
                      {row.processingStatus ? ` · ${row.processingStatus}` : ""}
                    </p>
                  </div>
                </div>
                <div className="col-span-2 xl:col-span-1">
                  <span className="xl:sr-only block text-xs text-text-muted mb-1">
                    Decision method
                  </span>
                  <MethodBadge row={row} />
                </div>
                <div>
                  <span className="xl:sr-only block text-xs text-text-muted mb-1">
                    Due date
                  </span>
                  <DueDate challenge={row} zone={report.timezone} detailed />
                </div>
                <div>
                  <span className="xl:sr-only block text-xs text-text-muted mb-1">
                    Submissions closed
                  </span>
                  {row.lifecycle === "Open"
                    ? "Still open"
                    : activityTime(row.closedAt, report.timezone)}
                </div>
                <div className="text-xs space-y-1">
                  <span className="xl:sr-only block text-text-muted">
                    Student activity
                  </span>
                  <p>
                    {row.firstViewedAt
                      ? `Viewed ${activityTime(row.firstViewedAt, report.timezone)}`
                      : "No recorded view"}
                  </p>
                  <p className="text-text-muted">
                    {row.studentSubmittedAt
                      ? `Submitted ${activityTime(row.studentSubmittedAt, report.timezone)}`
                      : "No submission time recorded"}
                  </p>
                </div>
                <div className="text-xs break-words space-y-1">
                  <span className="xl:sr-only block text-text-muted">
                    Decision summary
                  </span>
                  {row.summary.map((answer, index) => (
                    <p key={index}>
                      {answer.label}: {answerValue(answer.value)}
                    </p>
                  ))}
                  {row.answerCount > 2 && (
                    <p className="text-brand-blue">
                      +{row.answerCount - 2} more
                    </p>
                  )}
                  {!row.answerCount && (
                    <p className="text-text-muted">
                      {row.status === "SKIPPED"
                        ? "No decisions applied"
                        : "No saved decisions"}
                    </p>
                  )}
                </div>
              </button>
              {open && (
                <div
                  id={`challenge-details-${row.challengeId}`}
                  role="region"
                  aria-label={`${row.title} details`}
                >
                  {detail?.data ? (
                    <Details detail={detail.data} timezone={report.timezone} />
                  ) : detail?.error ? (
                    <div className="p-5">
                      <p role="alert">{detail.error}</p>
                      <button
                        type="button"
                        className="btn-outline mt-2"
                        onClick={() => fetchDetail(row.challengeId)}
                      >
                        Retry details
                      </button>
                    </div>
                  ) : (
                    <p className="p-5 text-text-muted" role="status">
                      Loading details…
                    </p>
                  )}
                </div>
              )}
            </article>
          );
        })}
        {!rows.length && (
          <p className="p-6 text-text-muted">
            {report.rows.length
              ? "No challenges match these filters."
              : "No published challenges have opened yet."}
          </p>
        )}
      </div>
      <p className="text-xs text-text-muted mt-3">
        Showing {rows.length} of {report.summary.total} published challenges ·
        Skipped challenges included
      </p>
    </section>
  );
}

function Overview({ classroomId, studentId, profileRefreshKey }: Props) {
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<{
    report?: ChallengeActivityReport;
    error?: string;
  }>({});
  useEffect(() => {
    const controller = new AbortController();
    getChallengeActivity(classroomId, studentId, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) setState({ report });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setState({
            error: "Challenge activity and current ledger could not be loaded.",
          });
      });
    return () => controller.abort();
  }, [classroomId, studentId, refresh]);
  const report = state.report;
  const ledger = (
    <div className="border-t border-ui-border pt-5 mt-5">
      <h3 className="heading-md">Current ledger</h3>
      {report ? (
        <>
          <p className="text-xs text-text-muted mt-1 mb-4">
            Current balances and cumulative totals
            {report.ledger.updatedAt
              ? ` · Updated ${activityTime(report.ledger.updatedAt, report.timezone)}`
              : ""}
          </p>
          {report.ledger.unreleasedCount > 0 && (
            <p className="badge-warning mb-3 text-xs">
              Includes {report.ledger.unreleasedCount} unreleased result
              {report.ledger.unreleasedCount === 1 ? "" : "s"}
            </p>
          )}
          {report.ledger.entries.length || report.ledger.initial ? (
            <MetricsKpiRow
              entry={{ metrics: currentLedgerMetrics(report) }}
              definitions={report.metricDefinitions}
            />
          ) : (
            <p className="text-sm text-text-muted">
              No ledger has been recorded yet.
            </p>
          )}
          {!!(report.ledger.entries.length || report.ledger.initial) &&
            !report.metricDefinitions.some((def) => def.displayIn?.kpi) && (
              <p className="text-sm text-text-muted">
                No ledger metrics are configured for display.
              </p>
            )}
        </>
      ) : (
        <p className="text-sm text-text-muted mt-2">
          {state.error
            ? "Current ledger is temporarily unavailable."
            : "Loading current ledger…"}
        </p>
      )}
    </div>
  );
  return (
    <>
      <div className="mb-6">
        {report ? (
          <ChallengeActivityTable
            key={refresh}
            report={report}
            loadDetail={(challengeId, signal) =>
              getChallengeActivityDetail(
                classroomId,
                studentId,
                challengeId,
                signal,
              )
            }
          />
        ) : (
          <section className="card">
            <h2 className="heading-lg">Challenge activity</h2>
            <p
              className="my-3 text-text-muted"
              role={state.error ? "alert" : "status"}
            >
              {state.error || "Loading challenge activity…"}
            </p>
            {state.error && (
              <button
                className="btn-outline"
                type="button"
                onClick={() => setRefresh((value) => value + 1)}
              >
                Retry
              </button>
            )}
          </section>
        )}
      </div>
      {report && (
        <button
          className="btn-outline mb-6"
          type="button"
          onClick={() => setRefresh((value) => value + 1)}
        >
          <RefreshCw className="size-4 mr-2" aria-hidden />
          Refresh ledger and challenges
        </button>
      )}
      <div className="mb-6">
        <section className="mb-6">
          <h2 className="heading-lg mb-4">Store profile</h2>
          <StudentProfileView
            key={profileRefreshKey}
            classroomId={classroomId}
            studentId={studentId}
            classroomName={report?.classroomName}
            currentLedger={ledger}
          />
        </section>
        <StudentActivity
          classroomId={classroomId}
          studentId={studentId}
          timezone={report?.timezone}
        />
      </div>
    </>
  );
}
export default function StudentChallengeOverview(props: Props) {
  return (
    <Overview key={`${props.classroomId}:${props.studentId}`} {...props} />
  );
}
