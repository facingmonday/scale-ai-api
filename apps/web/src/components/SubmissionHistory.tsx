import { useState, useEffect } from "react";
import { Dialog } from "primereact/dialog";
import {
  fetchSubmissions,
  type SubmissionEntry,
  type SubmissionHistory as Report,
} from "../services/studentActivity";

const actions: Record<string, string> = {
  submit: "Submission saved",
  update: "Submission updated",
  first_view: "First viewed",
  decision_generated: "Automatic decision",
  skipped: "Skipped",
  decisions_reset: "Decisions reset",
  opened: "Opened",
  reopened: "Reopened",
  submissions_closed: "Submissions locked",
  unpublished: "Unpublished",
  deadline: "Scheduled deadline",
  scheduled_lock: "Scheduled lock",
  processing_started: "Calculation started",
  processing_completed: "Results calculated",
  processing_failed: "Calculation failed",
  retry_queued: "Calculation retry",
  POINTS: "Points adjusted",
  AUTOMATIC: "Automatic grading restored",
  EXCUSED: "Excused",
  included: "Included in grading",
  excluded: "Excluded from grading",
};
const evidence: Record<string, string> = {
  VERIFIED: "Verified student submission",
  LEGACY_MANUAL: "Historical manual decision",
  LEGACY_UNKNOWN: "Historical credit, source unknown",
  UNKNOWN: "Student submission unverified",
  NONE: "No current decision",
  AUTOMATED: "Automated decision",
};
const show = (v: unknown) =>
  v === undefined ? "Removed" : typeof v === "string" ? v : JSON.stringify(v);
function SavedAnswers({
  entry,
  previous,
}: {
  entry: SubmissionEntry;
  previous?: SubmissionEntry;
}) {
  const groups = ["variables", "challengeVariableAnswers"] as const;
  return (
    <dl className="mt-3 text-sm">
      {groups.map((group) => {
        const next = entry.answers?.[group] || {},
          prior = previous?.answers?.[group] || {};
        return Array.from(
          new Set([...Object.keys(next), ...Object.keys(prior)]),
        ).map((key) => {
          const field =
            (group === "variables" ? "decision" : "challenge") + ":" + key;
          const changed =
            !!previous &&
            JSON.stringify(next[key]) !== JSON.stringify(prior[key]);
          return (
            <div
              key={field}
              className={`grid grid-cols-2 gap-2 p-2 break-words border-t border-ui-border ${changed ? "bg-amber-50 text-amber-950" : ""}`}
            >
              <dt>
                {entry.answers?.labels?.[field] ||
                  previous?.answers?.labels?.[field] ||
                  key}
              </dt>
              <dd className="whitespace-pre-wrap">
                {changed && (
                  <span className="block font-semibold">
                    Changed from{" "}
                    {prior[key] === undefined ? "empty" : show(prior[key])}
                  </span>
                )}
                {show(next[key])}
              </dd>
            </div>
          );
        });
      })}
    </dl>
  );
}
type Target = {
  userId: string;
  challengeId: string;
  name: string;
  title: string;
};
export default function SubmissionHistory({
  classroomId,
  target,
  onClose,
}: {
  classroomId: string;
  target?: Target;
  onClose: () => void;
}) {
  const [data, setData] = useState<Report>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    fetchSubmissions(classroomId, abort.signal, target)
      .then((r) => {
        if (!abort.signal.aborted) setData(r);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, [classroomId, target]);
  const time = (value?: string) =>
    value
      ? new Date(value).toLocaleString("en-US", {
          timeZone: data?.timezone,
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
          timeZoneName: "short",
        })
      : "Not recorded";
  const versions = new Map<string, SubmissionEntry>();
  return (
    <Dialog
      visible
      header={target ? "Submission history" : "My Submissions"}
      className="scale-history"
      style={{ width: "min(95vw, 48rem)" }}
      onHide={onClose}
    >
      {failed ? (
        <p role="alert">History unavailable. Reopen to try again.</p>
      ) : !data ? (
        <p>Loading submission history…</p>
      ) : (
        <>
          <div className="flex justify-between gap-2 flex-wrap">
            <h3 className="heading-md">
              {target
                ? target.name + " — " + target.title
                : "Saved answers and receipts"}
            </h3>
            <button
              className="btn-outline print:hidden"
              onClick={() => window.print()}
            >
              Print summary
            </button>
          </div>
          {target && (
            <div className="my-4 p-3 rounded-lg bg-ui-muted">
              <strong>{evidence[data.evidence || ""]}</strong>
              <p>First recorded submission · {time(data.first)}</p>
              <p>Latest save · {time(data.latest)}</p>
            </div>
          )}
          <p className="my-3 text-sm text-text-muted">
            Older activity may be incomplete. A missing receipt does not prove a
            missed submission. Sent means the email provider accepted the
            message.
          </p>
          {!data.entries.length && <p>No activity recorded.</p>}
          <ol className="divide-y divide-ui-border">
            {data.entries.map((entry, i) => {
              if (entry.action === "decisions_reset") versions.clear();
              const previous = versions.get(entry.challengeId || "");
              if (entry.answers) versions.set(entry.challengeId || "", entry);
              return (
                <li key={i} className="py-3">
                  <div className="flex justify-between gap-2 flex-wrap">
                    <strong>
                      {!target && entry.title + " · "}
                      {actions[entry.action] || entry.action}
                      {entry.points != null && " · " + entry.points + " points"}
                    </strong>
                    <time className="text-sm">{time(entry.at)}</time>
                  </div>
                  <p className="text-sm text-text-muted capitalize">
                    {entry.source}{" "}
                    {entry.actor && (
                      <span className="normal-case">{entry.actor}</span>
                    )}{" "}
                    {entry.method}
                  </p>
                  {entry.reason && (
                    <p className="break-words">{entry.reason}</p>
                  )}
                  {entry.answers && (
                    <>
                      <p className="text-xs mt-1 break-all">
                        {entry.historical
                          ? "Historical email receipt"
                          : "Submission reference #" + entry.id}
                        {entry.receipt
                          ? " · Receipt #" +
                            entry.receipt +
                            " · " +
                            entry.delivery
                          : " · No email recorded"}
                      </p>
                      <SavedAnswers entry={entry} previous={previous} />
                    </>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </Dialog>
  );
}
export function MySubmissions({ classroomId }: { classroomId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn-outline" onClick={() => setOpen(true)}>
        My Submissions
      </button>
      {open && (
        <SubmissionHistory
          classroomId={classroomId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
