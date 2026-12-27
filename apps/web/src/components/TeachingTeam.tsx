import { useEffect, useState } from "react";
import {
  schoolRequest,
  requestMessage,
  type Teacher,
} from "@/services/platform";

interface Team {
  ownerId: string;
  teachers: Teacher[];
  assigned: string[];
}

export default function TeachingTeam({
  room,
  school,
  onTransfer,
}: {
  room: string;
  school?: string;
  onTransfer?: () => void;
}) {
  const path = "/admin/class/" + room + "/teachers";
  const [team, setTeam] = useState<Team>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    schoolRequest<Team>(path, "GET", undefined, school)
      .then((data) => {
        if (current) setTeam(data);
      })
      .catch((err) => {
        if (current) setError(requestMessage(err));
      });
    return () => {
      current = false;
    };
  }, [path, school]);
  async function update(
    teacher: Teacher,
    action: "assign" | "remove" | "transfer",
  ) {
    const owner = action === "transfer";
    if (
      owner &&
      !window.confirm(
        "Transfer ownership to " +
          teacher.name +
          "? The previous owner loses classroom access. Future professor-funded enrollments use the new owner’s balance.",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await schoolRequest(
        path + "/" + teacher._id,
        action === "remove" ? "DELETE" : "PUT",
        { owner },
        school,
      );
      setTeam(await schoolRequest<Team>(path, "GET", undefined, school));
      if (owner) onTransfer?.();
    } catch (err) {
      setError(requestMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="p-5 border rounded-xl border-ui-border bg-ui-surface space-y-3">
      <h2 className="font-semibold text-lg">Teaching team</h2>
      <p className="text-sm text-text-muted">
        Co-teachers can manage this classroom, its files, student records and
        grades.
      </p>
      {error && <p role="alert">{error}</p>}
      {!team && !error && <p>Loading teachers…</p>}
      {team?.teachers.map((t) => {
        const assigned = team.assigned.includes(t._id);
        return (
          <div
            className="flex flex-wrap items-center gap-2 py-2 border-t border-ui-border"
            key={t._id}
          >
            <div className="flex-1">
              <strong>{t.name}</strong>
              <div className="text-text-muted text-sm break-all">{t.email}</div>
            </div>
            {team.ownerId === t._id ? (
              <span>Owner</span>
            ) : (
              <>
                <button
                  disabled={busy}
                  className="btn-outline"
                  onClick={() => update(t, assigned ? "remove" : "assign")}
                >
                  {assigned ? "Remove co-teacher" : "Assign co-teacher"}
                </button>
                {onTransfer && (
                  <button
                    disabled={busy}
                    className="btn-outline"
                    onClick={() => update(t, "transfer")}
                  >
                    Make owner
                  </button>
                )}
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
