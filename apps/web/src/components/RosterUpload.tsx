import { useState } from "react";
import {
  readCourseFile,
  saveFile,
  mapHeaders,
  mappedRows,
  fields,
} from "../utils/courseFiles";
import licensing from "../services/licensing";
import { getErrorMessage } from "../utils";
type Source = { table: string[][]; mapping: Record<string, number> };
type Result = {
  counts: Record<string, number>;
  matched: number;
  available: number | null;
  shortfall: number;
  digest: string;
  rows: Array<{
    line: number;
    email: string;
    studentId: string;
    lmsUsername: string;
    problem: string;
    action: string;
    warning: string;
  }>;
};
const names: Record<string, string> = {
  email: "Email",
  studentId: "Student ID",
  lmsUsername: "Username",
  firstName: "First name",
  lastName: "Last name",
  section: "Section",
};
function downloadReview(result: Result) {
  const records = result.rows
    .filter((r) => r.problem || r.warning)
    .map((r) => [
      r.line,
      r.email,
      r.studentId,
      r.lmsUsername,
      r.problem || r.warning,
    ]);
  const csv = [["Row", "Email", "Student ID", "Username", "Issue"], ...records]
    .map((row) =>
      row
        .map((x) => {
          const value = String(x);
          return (
            '"' +
            (/^[\s]*[=+@-]/.test(value) ? "'" : "") +
            value.replaceAll('"', '""') +
            '"'
          );
        })
        .join(","),
    )
    .join("\r\n");
  saveFile(
    new Blob(["\uFEFF", csv], { type: "text/csv" }),
    "roster-review.csv",
  );
}
export default function RosterUpload({
  classroomId,
  done,
}: {
  classroomId: string;
  done: (message: string) => void;
}) {
  const [sources, setSources] = useState<Record<string, Source>>({});
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [csv, setCsv] = useState("");
  const [edited, setEdited] = useState(false);
  async function choose(key: string, file?: File, fromEditor = false) {
    if (key === "rows" && !fromEditor) {
      setCsv("");
      setEdited(false);
    }
    setBusy(true);
    setError("");
    setResult(undefined);
    const copy = { ...sources };
    delete copy[key];
    try {
      if (file) {
        const table = await readCourseFile(file);
        copy[key] = { table, mapping: mapHeaders(table[0]) };
        if (key === "rows") {
          if (!fromEditor)
            setCsv(
              table
                .map((row) =>
                  row
                    .map((value) => '"' + value.replaceAll('"', '""') + '"')
                    .join(","),
                )
                .join("\n"),
            );
          setEdited(false);
        }
      }
    } catch (e) {
      setError(getErrorMessage(e) || "Check the file format.");
    } finally {
      setSources(copy);
      setBusy(false);
    }
  }
  async function submit(commit: boolean) {
    setBusy(true);
    setError("");
    try {
      const rows = Object.fromEntries(
        Object.entries(sources).map(([key, s]) => [
          key,
          mappedRows(s.table, s.mapping),
        ]),
      );
      if (!commit) setResult(await licensing.previewRoster(classroomId, rows));
      else {
        const imported = await licensing.importRoster(classroomId, {
          ...rows,
          digest: result?.digest,
        });
        setSources({});
        setCsv("");
        setEdited(false);
        setVersion((v) => v + 1);
        setResult(undefined);
        done(
          `Processed ${imported.imported} rows. ${imported.invalid} held for review.`,
        );
      }
    } catch (e) {
      setResult(undefined);
      setError(getErrorMessage(e) || "Unable to review this roster.");
    } finally {
      setBusy(false);
    }
  }
  const issues = result?.rows.filter((r) => r.problem || r.warning) || [];
  return (
    <fieldset disabled={busy} className="space-y-4 min-w-0">
      <div className="grid gap-4 md:grid-cols-2" key={version}>
        {["rows", "blackboard"].map((key) => {
          const source = sources[key];
          return (
            <div key={key} className="space-y-2 min-w-0">
              <label className="label">
                {key === "rows"
                  ? "Registration roster"
                  : "Blackboard gradebook (optional)"}
                <input
                  type="file"
                  className="input mt-1 w-full"
                  accept=".csv,.xls,.xlsx,.tsv"
                  onChange={(e) => void choose(key, e.target.files?.[0])}
                />
              </label>
              {source && (
                <details
                  open={
                    source.mapping[key === "rows" ? "email" : "lmsUsername"] < 0
                  }
                >
                  <summary className="cursor-pointer text-sm">
                    {source.table.length - 1} rows · Check column mapping
                  </summary>
                  <div className="grid grid-cols-2 gap-2 mt-2">
                    {Object.keys(fields).map((field) => (
                      <label className="text-xs" key={field}>
                        {names[field]}
                        <select
                          className="input w-full"
                          value={source.mapping[field]}
                          onChange={(e) => {
                            setResult(undefined);
                            setSources({
                              ...sources,
                              [key]: {
                                ...source,
                                mapping: {
                                  ...source.mapping,
                                  [field]: Number(e.target.value),
                                },
                              },
                            });
                          }}
                        >
                          <option value={-1}>Skip</option>
                          {source.table[0].map((h, i) => (
                            <option value={i} key={i}>
                              {h || "Column " + (i + 1)}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                </details>
              )}
            </div>
          );
        })}
      </div>
      <details>
        <summary className="cursor-pointer text-sm">
          Paste or edit registration CSV
        </summary>
        <textarea
          aria-label="Registration CSV"
          className="input my-2 min-h-36 font-mono text-sm"
          value={csv}
          placeholder={
            "email,studentId,firstName,lastName,section\nstudent@example.edu,001,Alex,Lee,A"
          }
          onChange={(e) => {
            setCsv(e.target.value);
            setEdited(true);
            setResult(undefined);
          }}
        />
        <button
          type="button"
          className="btn-outline"
          disabled={!edited || !csv.trim()}
          onClick={() =>
            void choose("rows", new File([csv], "roster.csv"), true)
          }
        >
          Apply CSV edits
        </button>
        {edited && (
          <p role="status">
            Apply your edits and check the column mapping before previewing.
          </p>
        )}
      </details>
      <p className="text-sm text-text-muted">
        Match campus email addresses to Blackboard usernames at uark.edu, or
        supply exact student IDs or usernames. Names are never used to match.
      </p>
      {error && <p role="alert">{error}</p>}
      <button
        className="btn-outline"
        disabled={
          edited ||
          !sources.rows ||
          sources.rows.mapping.email < 0 ||
          (!!sources.blackboard &&
            (sources.blackboard.mapping.lmsUsername < 0 ||
              sources.blackboard.mapping.studentId < 0))
        }
        onClick={() => void submit(false)}
      >
        {busy ? "Working…" : "Preview roster"}
      </button>
      {result && (
        <div className="space-y-3 rounded-xl border border-ui-border p-4">
          <p className="font-semibold">
            {sources.blackboard && `${result.matched} matched · `}
            {result.counts.add} new · {result.counts.update} updates ·{" "}
            {result.counts.unchanged} unchanged · {result.counts.review} held
            for review
          </p>
          {result.available !== null && (
            <p>
              {result.available} unreserved organization seats available.{" "}
              {result.shortfall > 0 && (
                <strong role="alert">
                  Possible shortfall of {result.shortfall} seats. Review access
                  before sharing the link.
                </strong>
              )}
            </p>
          )}
          {issues.length > 0 && (
            <button
              className="btn-outline"
              onClick={() => downloadReview(result)}
            >
              Download {issues.length} {issues.length === 1 ? "issue" : "issues"}
            </button>
          )}
          <div className="overflow-auto max-h-64">
            <table className="text-sm w-full text-left">
              <thead>
                <tr>
                  {["Row", "Email", "Student ID", "Username", "Action"].map(
                    (x) => (
                      <th className="p-2" key={x}>
                        {x}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {[
                  ...issues,
                  ...result.rows.filter((r) => !r.problem && !r.warning),
                ].map((r, i) => (
                  <tr className="border-t border-ui-border" key={i}>
                    <td className="p-2">{r.line}</td>
                    <td>{r.email}</td>
                    <td>{r.studentId}</td>
                    <td>{r.lmsUsername}</td>
                    <td>
                      {r.problem || r.action} {r.warning}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs">
            Rows held for review will be skipped. Correct them in the source and
            preview again. Missing IDs can be supplied later.
          </p>
          <button
            className="btn-teal"
            disabled={
              !result.counts.add &&
              !result.counts.update &&
              !result.counts.unchanged
            }
            onClick={() => void submit(true)}
          >
            Import reviewed changes
          </button>
        </div>
      )}
    </fieldset>
  );
}
