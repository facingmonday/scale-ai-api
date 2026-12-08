import {
  DueDate,
  DueSort,
  DueFilter,
  byDue,
  dueKey,
  dueLabel,
} from "../../components/DueDate";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import BasicLayout from "../../components/Layouts/BasicLayout";
import { useAuth } from "../../context/AuthContext";
import { CompletionBadge } from "../../components/CompletionBadge";
import {
  CompletionTabs,
  matchesGroup,
  type Group,
} from "../../components/CompletionTabs";
import {
  useCompletionReport,
  type DetailedReport,
} from "../../components/ClassroomCompletion";

const pageSize = 30;

export function CompletionTable({ report }: { report: DetailedReport }) {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const status = params.get("status");
  const group: Group =
    status === "missed" || status === "outstanding" || status === "completed"
      ? status
      : "all";
  const zone = useAuth().activeClassroom?.automationSettings?.timezone;
  const dueDate = params.get("dueDate") || "";
  const order = params.get("dueOrder") === "desc" ? "desc" : "asc";
  const available = report.challenges
    .map((c, index) => ({ ...c, index }))
    .sort(byDue(order));
  const dated = available.filter(
    (c) => !dueDate || dueKey(c, zone) === dueDate,
  );
  const selected = params.get("challenge");
  const challenge = dated.find((c) => c.id === selected);
  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (key === "dueDate") next.delete("challenge");
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
    setPage(0);
  }
  const columns = dated.filter((c) => !challenge || challenge.id === c.id);
  const search = query.trim().toLowerCase();
  const students = report.students.filter((s) =>
    [s.name, s.name.split(", ").reverse().join(" "), s.studentNumber].some(
      (v) => v.toLowerCase().includes(search),
    ),
  );
  const statuses = students.flatMap((s) =>
    columns.map((c) => s.statuses[c.index]),
  );
  const rows = students
    .map((s) => ({
      ...s,
      missed: columns.filter((c) => s.statuses[c.index] === "NOT_COMPLETED")
        .length,
      matching: columns.filter((c) => matchesGroup(s.statuses[c.index], group)),
    }))
    .filter((s) => s.matching.length)
    .sort(
      (a, b) =>
        (group === "all"
          ? b.missed - a.missed
          : b.matching.length - a.matching.length) ||
        a.name.localeCompare(b.name),
    );
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const current = Math.min(lastPage, page);
  const start = current * pageSize;
  if (!report.students.length || !report.challenges.length)
    return (
      <p className="card">
        {!report.students.length
          ? "No students are enrolled yet."
          : "No challenges have opened yet."}
      </p>
    );
  return (
    <section className="card space-y-5">
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex-1 min-w-48 text-sm font-medium">
          Student
          <input
            className="input mt-1 w-full"
            type="search"
            placeholder="Search name or student ID"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </label>
        <label className="flex-1 min-w-48 text-sm font-medium">
          Challenge
          <select
            className="input mt-1 w-full"
            value={challenge?.id || ""}
            onChange={(e) => setFilter("challenge", e.target.value)}
          >
            <option value="">All published challenges</option>
            {dated.map((c) => (
              <option key={c.id} value={c.id}>
                {dueLabel(c, zone)} · {c.title}
              </option>
            ))}
          </select>
        </label>
        <DueFilter
          challenges={available}
          zone={zone}
          value={dueDate}
          onChange={(v) => setFilter("dueDate", v)}
        />
        <DueSort value={order} onChange={(v) => setFilter("dueOrder", v)} />
        <button
          className="btn-outline"
          onClick={() => {
            setParams({});
            setQuery("");
            setPage(0);
          }}
        >
          Clear filters
        </button>
      </div>
      <CompletionTabs
        statuses={statuses}
        group={group}
        unit="student submissions"
        onChange={(g) => setFilter("status", g === "all" ? "" : g)}
      />
      <p role="status" className="text-sm text-text-secondary">
        {rows.length
          ? `Showing ${start + 1}–${Math.min(start + pageSize, rows.length)} of ${rows.length} students`
          : !columns.length
            ? "No challenges match this due date."
            : "No students match these filters."}
        {group === "missed" &&
          rows.length > 0 &&
          " · Only missed challenges are shown."}
      </p>
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-ui-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-ui-muted">
              <tr>
                <th
                  scope="col"
                  className="sticky left-0 z-10 min-w-44 bg-ui-muted p-3"
                >
                  Student
                </th>
                {group === "all" ? (
                  columns.map((c) => (
                    <th
                      key={c.id}
                      scope="col"
                      className="min-w-44 p-3 align-top"
                    >
                      <Link
                        className="hover:underline"
                        to={`/challenges/${c.id}`}
                      >
                        <DueDate challenge={c} zone={zone} />
                        {c.title}
                      </Link>
                      <div className="mt-1 text-xs font-normal text-text-secondary">
                        {
                          students.filter(
                            (s) => s.statuses[c.index] === "COMPLETED",
                          ).length
                        }{" "}
                        completed ·{" "}
                        {
                          students.filter(
                            (s) => s.statuses[c.index] === "NOT_COMPLETED",
                          ).length
                        }{" "}
                        not completed
                      </div>
                    </th>
                  ))
                ) : (
                  <th scope="col" className="p-3">
                    Matching challenges
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.slice(start, start + pageSize).map((s) => (
                <tr key={s.id} className="border-t border-ui-border">
                  <th
                    scope="row"
                    className="sticky left-0 bg-ui-surface p-3 align-top"
                  >
                    <Link
                      className="text-brand-blue hover:underline"
                      to={`/students/${s.id}?classroomId=${report.classroomId}`}
                    >
                      {s.name}
                    </Link>
                    {s.studentNumber && (
                      <div className="text-xs font-normal text-text-muted">
                        {s.studentNumber}
                      </div>
                    )}
                    {group === "all" && !challenge && (
                      <div
                        className={
                          s.missed
                            ? "mt-1 text-xs text-rose-700 dark:text-rose-300"
                            : "mt-1 text-xs font-normal text-text-muted"
                        }
                      >
                        {s.missed} not completed
                      </div>
                    )}
                  </th>
                  {group === "all" ? (
                    columns.map((c) => (
                      <td key={c.id} className="p-3">
                        <CompletionBadge
                          data={{ completionStatus: s.statuses[c.index] }}
                        />
                      </td>
                    ))
                  ) : (
                    <td className="p-3">
                      <ul className="space-y-2">
                        {s.matching.map((c) => (
                          <li
                            key={c.id}
                            className="flex flex-wrap items-center gap-2"
                          >
                            <CompletionBadge
                              data={{ completionStatus: s.statuses[c.index] }}
                            />
                            <Link
                              to={`/challenges/${c.id}`}
                              className="hover:underline"
                            >
                              <DueDate challenge={c} zone={zone} />
                              {c.title}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {lastPage > 0 && (
        <div className="flex items-center justify-end gap-3">
          <button
            className="btn-outline"
            disabled={!current}
            onClick={() => setPage(current - 1)}
          >
            Previous
          </button>
          <span>
            Page {current + 1} of {lastPage + 1}
          </span>
          <button
            className="btn-outline"
            disabled={current === lastPage}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}

export default function Completion() {
  const { activeClassroom } = useAuth();
  const { report, failed, refresh } = useCompletionReport<DetailedReport>(
    activeClassroom?._id,
    true,
  );
  return (
    <BasicLayout>
      <div className="page">
        <div className="container space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm text-text-muted">{activeClassroom?.name}</p>
              <h1 className="heading-xl">Challenge completion</h1>
            </div>
            <button className="btn-outline" onClick={refresh}>
              Refresh
            </button>
          </div>
          <p className="text-sm text-text-secondary">
            Each count represents one student and one challenge. Only a student
            submission counts as completed. Still open includes overdue work
            that can still be submitted.
          </p>
          {!activeClassroom?._id ? (
            <p>Select a classroom to view completion.</p>
          ) : failed ? (
            <p role="alert">Unable to load completion. Refresh to try again.</p>
          ) : !report ? (
            <p role="status">Loading completion…</p>
          ) : (
            <CompletionTable key={report.classroomId} report={report} />
          )}
        </div>
      </div>
    </BasicLayout>
  );
}
