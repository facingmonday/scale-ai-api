import { useEffect, useState } from "react";
import axios from "axios";
import { useAuth } from "@/context/AuthContext";
import classroomService, { type LifecycleChange } from "@/services/classroom";
import type { ClassroomLifecycle } from "@/types/classroom";
import { displayDate } from "../utils/classroomDate";

export default function ClassroomClosure({ id }: { id: string }) {
  const { refetchMe, activeClassroom } = useAuth();
  const currentStatus =
    activeClassroom?._id === id ? activeClassroom.lifecycle?.status : undefined;
  const [info, setInfo] = useState<ClassroomLifecycle>();
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [access, setAccess] =
    useState<ClassroomLifecycle["closedAccess"]>("read_only");
  const [days, setDays] = useState("14");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [confirmation, setConfirmation] = useState<{
    change: LifecycleChange;
    items: string[];
  } | null>(null);
  function load(data: ClassroomLifecycle) {
    setInfo(data);
    setAccess(data.closedAccess);
    setDays(String(data.enrollmentDays));
    setTime("");
    setDate("");
  }
  useEffect(() => {
    let current = true;
    classroomService
      .lifecycle(id)
      .then((data) => {
        if (current) load(data);
      })
      .catch(() => {
        if (current)
          setError("Unable to load classroom settings. Refresh to try again.");
      });
    return () => {
      current = false;
    };
  }, [id, currentStatus]);

  async function save(change: LifecycleChange) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const next = await classroomService.lifecycle(id, change);
      load(next);
      setConfirmation(null);
      setSuccess("Classroom settings saved.");
      await refetchMe();
    } catch (e) {
      const detail = axios.isAxiosError(e) ? e.response?.data : null;
      if (detail?.code === "CLOSURE_CONFLICT") {
        setConfirmation({ change, items: detail.details.items });
      } else {
        setConfirmation(null);
        setError(
          detail?.error || "Unable to update the classroom. Please try again.",
        );
      }
    } finally {
      setBusy(false);
    }
  }
  if (!info)
    return <p role="status">{error || "Loading classroom settings…"}</p>;
  const ended = info.status === "closed";
  const revision = info.revision;
  const limit = Number(days);
  const action = (action: LifecycleChange["action"]) => {
    const change = {
      action,
      revision,
      access,
      ...(action === "schedule" ? { date, time } : {}),
    };
    if (action === "close" || action === "reopen")
      setConfirmation({ change, items: [] });
    else void save(change);
  };
  return (
    <div className="space-y-5">
      {error && (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      )}
      {success && (
        <p className="text-sm text-brand-teal" role="status">
          {success}
        </p>
      )}
      <section className="card space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="heading-lg">Classroom closure</h2>
          <strong className="badge bg-ui-muted">
            {info.closesAt
              ? (ended ? "Closed " : "Closes ") +
                displayDate(info.closesAt, info.timezone)
              : "Open · No closing date"}
          </strong>
        </header>
        <p className="text-sm text-text-muted">
          Closing stops new submissions and enrollment. You can finish grading
          and release results. Seats stay assigned and the classroom allowance
          stays the same.
        </p>
        <fieldset className="space-y-4" disabled={busy || !!confirmation}>
          <legend className="font-semibold mb-2">
            Learner access after closure
          </legend>
          <div className="grid gap-3 md:grid-cols-2">
            {(["read_only", "none"] as const).map((value) => (
              <label
                key={value}
                className={`cursor-pointer rounded-xl border p-4 flex gap-3 ${access === value ? "border-brand-teal bg-brand-teal/5" : "border-ui-border"}`}
              >
                <input
                  type="radio"
                  name="closedAccess"
                  checked={access === value}
                  onChange={() => setAccess(value)}
                />
                <span>
                  <strong>
                    {value === "read_only" ? "Read-only" : "No access"}
                  </strong>
                  <span className="block text-sm text-text-muted">
                    {value === "read_only"
                      ? "Review materials, past work and released feedback."
                      : "Hide the classroom and block its files and results."}
                  </span>
                </span>
              </label>
            ))}
          </div>
          {access !== info.closedAccess && (
            <button className="btn-outline" onClick={() => action("access")}>
              Save access
            </button>
          )}
          {!ended && (
            <>
              <div className="flex flex-wrap gap-4 items-end">
                <label className="text-sm font-semibold">
                  Closing date
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="input block mt-1"
                  />
                </label>
                <label className="text-sm font-semibold">
                  Time (optional)
                  <input
                    type="time"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    className="input block mt-1"
                  />
                </label>
                <button
                  className="btn-teal"
                  disabled={!date}
                  onClick={() => action("schedule")}
                >
                  {info.closesAt ? "Change closing date" : "Schedule closure"}
                </button>
              </div>
              <p className="text-sm text-text-muted">
                {info.timezone} · Leave the time blank to include the entire
                day. Students see a notice in SCALE only.
              </p>
            </>
          )}
          <div className="border-t border-ui-border pt-4 flex flex-wrap gap-3">
            {info.status === "scheduled" && (
              <button
                className="btn-outline"
                onClick={() => void save({ action: "cancel", revision })}
              >
                Cancel scheduled closure
              </button>
            )}
            <button
              className="btn-outline"
              onClick={() => action(ended ? "reopen" : "close")}
            >
              {ended ? "Reopen classroom" : "Close now"}
            </button>
          </div>
        </fieldset>
        {confirmation && (
          <div
            role="alert"
            className="space-y-3 border border-ui-border rounded-lg bg-ui-muted p-4"
          >
            <strong>
              {confirmation.items.length
                ? "This closure affects scheduled work"
                : confirmation.change.action === "close"
                  ? "Close this classroom now?"
                  : "Reopen this classroom?"}
            </strong>
            {confirmation.change.action === "schedule" && (
              <p>
                Closing on {confirmation.change.date}{" "}
                {confirmation.change.time
                  ? "at " + confirmation.change.time
                  : "at the end of the day"}{" "}
                ({info.timezone}).
              </p>
            )}
            {confirmation.items.length > 0 && (
              <ul className="list-disc pl-5">
                {confirmation.items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            )}
            <p className="text-sm">
              {confirmation.change.action === "reopen"
                ? "Future events resume. Missed events stay skipped. The original enrollment deadline still applies."
                : "Submissions end at closure. Scheduled openings and reminders during closure will be skipped. " +
                  (access === "none"
                    ? "Learners lose access."
                    : "Learners keep read-only access.")}
            </p>
            <div className="flex gap-3">
              <button
                className="btn-outline"
                disabled={busy}
                onClick={() => setConfirmation(null)}
              >
                Go back
              </button>
              <button
                className="btn-teal"
                disabled={busy}
                onClick={() =>
                  void save({
                    ...confirmation.change,
                    confirm: confirmation.items.length > 0,
                  })
                }
              >
                {confirmation.change.action === "reopen"
                  ? "Reopen classroom"
                  : confirmation.change.action === "schedule"
                    ? "Schedule anyway"
                    : "Confirm closure"}
              </button>
            </div>
          </div>
        )}
      </section>
      <section className="card space-y-4">
        <h2 className="heading-lg">Enrollment window</h2>
        {info.enrollmentEndsAt ? (
          <p>
            Original deadline ·{" "}
            {displayDate(info.enrollmentEndsAt, info.timezone)}
          </p>
        ) : (
          <div className="flex flex-wrap gap-3 items-end">
            <label className="text-sm font-semibold">
              Days after the first live challenge
              <input
                className="input block mt-1"
                type="number"
                min={1}
                max={30}
                value={days}
                onChange={(e) => setDays(e.target.value)}
              />
            </label>
            <button
              className="btn-outline"
              disabled={
                busy ||
                !!confirmation ||
                !Number.isInteger(limit) ||
                limit < 1 ||
                limit > 30 ||
                limit === info.enrollmentDays
              }
              onClick={() =>
                void save({
                  action: "enrollment",
                  enrollmentDays: limit,
                  revision,
                })
              }
            >
              Save window
            </button>
          </div>
        )}
        <p className="text-sm text-text-muted">
          Choose 1 to 30 days before the first challenge opens. Closing and
          reopening does not extend enrollment. Students already on the roster
          can still claim their places while the class is open.
        </p>
      </section>
    </div>
  );
}
