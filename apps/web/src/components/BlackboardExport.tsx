import { useState } from "react";
import { Dialog } from "primereact/dialog";
import { readCourseFile, saveFile } from "../utils/courseFiles";
import service from "../services/gradebook";
import { getErrorMessage } from "../utils";
import type { GradeColumn } from "../types/gradebook";

type Review = {
  matched: number;
  digest: string;
  issues: { line?: number; name: string; reason: string }[];
  changes: { line: number; column: number; previous: string; score: number }[];
};
export default function BlackboardExport({
  classroomId,
  columns,
}: {
  classroomId: string;
  columns: GradeColumn[];
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [table, setTable] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [result, setResult] = useState<Review>();
  const [page, setPage] = useState(0);
  const username = table[0]?.findIndex(
    (h) => h.trim().toLowerCase() === "username",
  );
  const choices =
    table[0]?.flatMap((h, i) =>
      /\[Total Pts:\s*[\d.]+\s+Score\]\s*\|\s*\d+\s*$/i.test(h) ? [i] : [],
    ) || [];
  const targets = columns.filter(
    (c) => c.pointsPossible !== null && !c.excluded,
  );
  const selections = targets
    .filter((c) => mapping[c.id] >= 0)
    .map((c) => ({ challengeId: c.id, column: mapping[c.id] }));
  function reset() {
    setTable([]);
    setResult(undefined);
    setMapping({});
    setError("");
    setPage(0);
  }
  async function choose(file?: File) {
    reset();
    if (!file) return;
    setBusy(true);
    try {
      setTable(await readCourseFile(file));
    } catch (e) {
      setError(getErrorMessage(e) || "Unable to read file.");
    } finally {
      setBusy(false);
    }
  }
  async function generate(digest?: string) {
    setBusy(true);
    setError("");
    try {
      const response = await service.blackboard(
        classroomId,
        table,
        selections,
        digest,
      );
      if (digest) saveFile(response, "blackboard-grades.csv");
      else {
        setResult(response);
        setPage(0);
      }
    } catch (e) {
      setError(
        digest
          ? "Download failed or scores have changed. Preview again."
          : getErrorMessage(e) || "Check your gradebook and score columns.",
      );
      setResult(undefined);
    } finally {
      setBusy(false);
    }
  }
  async function reconcile() {
    setBusy(true);
    setError("");
    try {
      const report = await service.reconciliation(classroomId);
      saveFile(
        new Blob([JSON.stringify(report, null, 2)], {
          type: "application/json",
        }),
        "grade-reconciliation.json",
      );
    } catch (e) {
      setError(getErrorMessage(e) || "Grade review unavailable.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap gap-3 items-center">
      <button className="btn-outline" onClick={() => setOpen(true)}>
        Export to Blackboard
      </button>
      <button
        className="text-sm underline"
        disabled={busy}
        onClick={() => void reconcile()}
      >
        Download historical grade comparison
      </button>
      {!open && error && <p role="alert">{error}</p>}
      <Dialog
        visible={open}
        header="Export to Blackboard Ultra"
        style={{ width: "min(95vw, 54rem)" }}
        closable={!busy}
        onHide={() => {
          if (!busy) {
            reset();
            setOpen(false);
          }
        }}
      >
        <fieldset disabled={busy} className="space-y-4 min-w-0">
          <p>
            Download a fresh gradebook from this Blackboard section. Select the
            original CSV or tab-delimited XLS. All active students are included,
            regardless of the gradebook search. Only matched students with
            numeric scores in mapped columns will change.
          </p>
          <input
            aria-label="Blackboard gradebook"
            className="input"
            type="file"
            accept=".csv,.xls,.tsv"
            onChange={(e) => void choose(e.target.files?.[0])}
          />
          {table.length > 0 &&
            (!choices.length || username < 0 ? (
              <p role="alert">
                Choose an original Blackboard download containing Username and
                existing score columns with column IDs.
              </p>
            ) : (
              <>
                <p className="text-sm">
                  {table.length - 1} Blackboard rows. Match the maximum points
                  for each assignment. Leave unwanted columns unchanged.
                </p>
                <div className="max-h-60 space-y-2 overflow-y-auto">
                  {targets.map((c) => (
                    <label
                      className="grid sm:grid-cols-2 gap-2 items-center text-sm"
                      key={c.id}
                    >
                      <span>
                        {c.title} ({c.pointsPossible} {c.pointsPossible === 1 ? "pt" : "pts"})
                      </span>
                      <select
                        className="input min-w-0"
                        value={mapping[c.id] ?? -1}
                        onChange={(e) => {
                          setMapping({
                            ...mapping,
                            [c.id]: Number(e.target.value),
                          });
                          setResult(undefined);
                          setError("");
                        }}
                      >
                        <option value={-1}>Leave unchanged</option>
                        {choices.map((i) => (
                          <option
                            key={i}
                            disabled={selections.some(
                              (m) => m.column === i && m.challengeId !== c.id,
                            )}
                            value={i}
                          >
                            {table[0][i]}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <button
                  className="btn-outline"
                  disabled={!selections.length}
                  onClick={() => void generate()}
                >
                  Preview changes
                </button>
              </>
            ))}
          {error && <p role="alert">{error}</p>}
          {busy && <p role="status">Checking gradebook…</p>}
          {result && (
            <>
              <p className="font-semibold">
                {result.matched} {result.matched === 1 ? "student" : "students"} matched ·{" "}
                {result.changes.length} {result.changes.length === 1 ? "score change" : "score changes"} ·{" "}
                {result.issues.length} {result.issues.length === 1 ? "issue" : "issues"}
              </p>
              <p className="text-sm">
                Pending, excused, excluded and ungraded work keeps its existing Blackboard grade.
                {!result.changes.length && " No scores to update."}
              </p>
              {result.issues.length > 0 && (
                <details open>
                  <summary>Rows left unchanged</summary>
                  <ul className="overflow-auto max-h-36">
                    {result.issues.map((r, i) => (
                      <li key={i}>
                        {r.line && "Row " + r.line + " "}
                        {r.name} — {r.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <div className="overflow-auto max-h-60">
                <table className="text-sm text-left w-full">
                  <thead>
                    <tr>
                      <th>Username</th>
                      <th>Column</th>
                      <th>Previous</th>
                      <th>New</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.changes
                      .slice(page * 100, page * 100 + 100)
                      .map((r) => (
                        <tr
                          className="border-t border-ui-border"
                          key={r.line + "-" + r.column}
                        >
                          <td>{table[r.line - 1][username]}</td>
                          <td>{table[0][r.column]}</td>
                          <td>{r.previous || "Empty"}</td>
                          <td>{r.score}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              {result.changes.length > 100 && (
                <div className="flex gap-2 items-center">
                  <button
                    className="btn-outline"
                    disabled={!page}
                    onClick={() => setPage(page - 1)}
                  >
                    Previous
                  </button>
                  Page {page + 1} of {Math.ceil(result.changes.length / 100)}
                  <button
                    className="btn-outline"
                    disabled={(page + 1) * 100 >= result.changes.length}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
              <p className="text-sm">
                Check overwrites carefully. Upload this file in Blackboard and
                select only the reviewed columns.
              </p>
              <button
                disabled={!result.changes.length}
                className="btn-teal"
                onClick={() => void generate(result.digest)}
              >
                Download reviewed CSV
              </button>
            </>
          )}
        </fieldset>
      </Dialog>
    </div>
  );
}
