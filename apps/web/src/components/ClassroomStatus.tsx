import { useEffect, useRef } from "react";
import type { Classroom, ClassroomLifecycle } from "@/types/classroom";
import type { BillingSummary } from "@/types/licensing";
import { useAuth } from "@/context/AuthContext";

import { displayDate } from "../utils/classroomDate";

export function ClassroomStatus({
  room,
  teacher = false,
}: {
  room: Classroom;
  teacher?: boolean;
}) {
  const info = room.lifecycle;
  const ended = info?.status === "closed";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span
        className={
          ended || room.isActive === false
            ? "badge bg-ui-muted text-text-secondary"
            : "badge badge-success"
        }
      >
        {ended ? "Closed" : room.isActive === false ? "Inactive" : "Open"}
      </span>
      {teacher && info && (
        <span className="text-text-muted capitalize">{info.allocation}</span>
      )}
      {info?.closesAt && (
        <span className="text-text-secondary">
          {ended ? "Closed" : "Closes"}{" "}
          {displayDate(info.closesAt, info.timezone)} ·{" "}
          {info.closedAccess === "none" ? "No learner access" : "Read-only"}
          {!ended && " afterward"}
        </span>
      )}
    </div>
  );
}

export function Allowance({
  capacity,
}: {
  capacity: BillingSummary["classroomCapacity"];
}) {
  if (!capacity) return null;
  return (
    <div
      role="status"
      className="text-sm mb-4 flex flex-wrap items-center gap-x-4 gap-y-2"
    >
      <strong>Classrooms</strong>
      <span>{capacity.available} available</span>
      <span>{capacity.reserved} reserved</span>
      <span>{capacity.used} used</span>
      {!capacity.allowed && (
        <a
          className="font-semibold underline text-brand-blue"
          href="https://scalelxp.com/contact"
          target="_blank"
          rel="noreferrer"
        >
          Contact SCALE for more classrooms
        </a>
      )}
    </div>
  );
}

function accessLabel(info: ClassroomLifecycle) {
  return info.closedAccess === "none"
    ? "Learner access ends"
    : "Learners can review their work and released feedback";
}

export function ClassroomNotice() {
  const { activeClassroom: room, refetchMe, userRole } = useAuth();
  const refresh = useRef(refetchMe);
  useEffect(() => {
    refresh.current = refetchMe;
  }, [refetchMe]);
  const info = room?.lifecycle;
  useEffect(() => {
    if (!room?._id) return;
    const update = () => {
      if (!document.hidden) void refresh.current();
    };
    const ms = info?.closesAt
      ? Date.parse(info.closesAt) - Date.now()
      : Infinity;
    const cutoff =
      info?.status === "scheduled" && ms < 2147483000
        ? window.setTimeout(update, Math.max(500, ms + 200))
        : undefined;
    const poll = window.setInterval(update, 60000);
    window.addEventListener("focus", update);
    return () => {
      clearTimeout(cutoff);
      clearInterval(poll);
      window.removeEventListener("focus", update);
    };
  }, [room?._id, info?.closesAt, info?.status]);
  if (!info?.closesAt) return null;
  const ended = info.status === "closed";
  const admin = userRole === "org:admin";
  return (
    <aside
      role="status"
      className="container my-3 rounded-lg border border-ui-border bg-ui-surface px-4 py-3 text-sm text-text-secondary"
    >
      <strong className="text-text-primary">
        {ended ? "Class closed" : "Class closes"}{" "}
        {displayDate(info.closesAt, info.timezone)}.{" "}
      </strong>
      {admin
        ? accessLabel(info) + (ended ? "." : " at closure.")
        : ended
          ? "You can review your work and released feedback. Submissions are closed."
          : "Submit your decisions before then. " +
            (info.closedAccess === "none"
              ? "You will lose access to this class."
              : "Afterward you can review your work and released feedback.")}
    </aside>
  );
}
