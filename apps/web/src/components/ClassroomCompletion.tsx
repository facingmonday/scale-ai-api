import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import axios from "axios";
import TokenHandler from "../services/base";
import { API_HOST, API_VERSION } from "../config";
import type { Completion } from "../types/completion";

export type Status = NonNullable<Completion["completionStatus"]>;
export type Counts = { completed: number; missed: number; outstanding: number };
export type StudentCounts = Counts & { id: string };
export interface Report {
  classroomId: string;
  totals: Counts & { studentsMissing: number };
  challenges: (Counts & { id: string; title: string; dueAt: string | null })[];
  students: StudentCounts[];
}
export interface DetailedReport extends Report {
  students: (StudentCounts & {
    name: string;
    studentNumber: string;
    statuses: Status[];
  })[];
}

export function useCompletionReport<T extends Report = Report>(
  classroomId?: string | null,
  details = false,
  refreshKey?: unknown,
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!classroomId) return;
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      try {
        const headers = await TokenHandler.getHeaders({ signal });
        const response = await axios.get<T>(
          `${API_HOST}/${API_VERSION}/admin/class/${classroomId}/completion`,
          { headers, signal, params: { details } },
        );
        if (!signal.aborted) {
          setData(response.data);
          setError(undefined);
        }
      } catch {
        if (!signal.aborted) {
          setError(classroomId!);
          setData(undefined);
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [classroomId, details, revision, refreshKey]);
  return {
    report: data?.classroomId === classroomId ? data : undefined,
    failed: !!classroomId && error === classroomId,
    refresh: () => setRevision((n) => n + 1),
  };
}

export function ProgressCounts({ counts }: { counts?: Counts }) {
  if (!counts) return <>—</>;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums">
      <span className="whitespace-nowrap">{counts.completed} completed</span>
      <span
        className={
          counts.missed
            ? "rounded-full bg-rose-100 px-2 py-1 font-semibold text-rose-900 whitespace-nowrap"
            : "text-text-muted whitespace-nowrap"
        }
      >
        {counts.missed} not completed
      </span>
      {counts.outstanding > 0 && (
        <span className="whitespace-nowrap rounded-full bg-amber-100 px-2 py-1 text-amber-900">
          {counts.outstanding} still open
        </span>
      )}
    </span>
  );
}

export function ClassroomCompletionSummary({
  state,
}: {
  state: ReturnType<typeof useCompletionReport>;
}) {
  const { report, failed, refresh } = state;
  if (failed)
    return (
      <p role="alert" className="card">
        Challenge completion unavailable.{" "}
        <button className="underline" onClick={refresh}>
          Try again
        </button>
      </p>
    );
  if (!report)
    return (
      <p role="status" className="text-text-muted">
        Loading challenge completion…
      </p>
    );
  const { totals, students } = report;
  return (
    <section
      className="card flex flex-wrap items-center justify-between gap-4"
      aria-label="Challenge completion"
    >
      <div>
        <h2 className="heading-md">Challenge completion</h2>
        <p className="my-2 text-sm">
          {totals.studentsMissing ? (
            <strong>
              {totals.studentsMissing} of {students.length} students missed at
              least one challenge.
            </strong>
          ) : report.challenges.length ? (
            "No missed challenges on the current roster."
          ) : (
            "No challenges have opened yet."
          )}
        </p>
        <ProgressCounts counts={totals} />
      </div>
      <div className="flex flex-wrap gap-2">
        {totals.missed > 0 && (
          <Link className="btn-outline" to="/completion?status=missed">
            See who missed work
          </Link>
        )}
        <Link className="btn-teal" to="/completion">
          View class completion
        </Link>
      </div>
    </section>
  );
}
