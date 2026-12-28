import { useEffect, useState } from "react";
import { requestMessage, schoolRequest } from "@/services/platform";

import { toolNames } from "../utils/teachingTools";
const names = { master: "All teaching tools", ...toolNames };
const sources = {
  platform: "platform settings",
  organization: "school settings",
  classroomAdmin: "the platform administrator for this classroom",
  classroom: "classroom teachers",
};
type Level = keyof typeof sources;
type Key = keyof typeof names;
interface Settings {
  values: Record<Key, boolean>;
  blocked: Record<Key, Level | null>;
}
type Props = {
  level: Level;
  path?: string;
  classroom?: string;
};

export default function TeachingControls({
  level,
  path = "/teaching-tools/settings",
  classroom,
}: Props) {
  const [open, setOpen] = useState(level === "classroom");
  const [state, setState] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!open) return;
    let current = true;
    const invalidate = () => refresh((n) => n + 1);
    window.addEventListener("teaching-settings", invalidate);
    schoolRequest<Settings>(path, "GET", undefined, undefined, classroom)
      .then((data) => {
        if (current) {
          setState(data);
          setError("");
        }
      })
      .catch((err) => {
        if (current) setError(requestMessage(err));
      });
    return () => {
      current = false;
      window.removeEventListener("teaching-settings", invalidate);
    };
  }, [path, classroom, open, revision]);

  async function toggle(key: Key, enabled: boolean) {
    setBusy(true);
    setError("");
    try {
      setState(
        await schoolRequest<Settings>(
          path,
          "PATCH",
          { [key]: enabled },
          undefined,
          classroom,
        ),
      );
      if (level === "organization")
        window.dispatchEvent(new Event("teaching-settings"));
    } catch (err) {
      setError(requestMessage(err));
    } finally {
      setBusy(false);
    }
  }
  const title =
    level === "platform"
      ? "Teaching tools across SCALE"
      : level === "organization"
        ? "School teaching tools"
        : "Classroom teaching tools";
  return (
    <section className="rounded-xl border border-ui-border bg-ui-surface p-4">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-3 text-left font-semibold"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span>
          <i className="pi pi-book mr-2 text-brand-teal" aria-hidden />
          {title}
        </span>
        <i
          className={open ? "pi pi-chevron-up" : "pi pi-chevron-down"}
          aria-hidden
        />
      </button>
      {open && (
        <>
          <p className="text-sm text-text-muted mt-2">
            Changes save immediately. Turning a tool off stops new files and
            retries. Teachers keep access to saved files.
          </p>
          {error && (
            <p role="alert" className="text-sm text-red-500">
              {error}
            </p>
          )}
          {!state && !error && <p role="status">Loading settings…</p>}
          {state &&
            (Object.keys(names) as Key[]).map((key) => {
              const source = state.blocked[key];
              const inherited = source && source !== level;
              return (
                <label
                  key={key}
                  className={
                    "flex justify-between items-center gap-4 border-t border-ui-border mt-3 pt-3 " +
                    (key === "master" ? "font-semibold" : "pl-5")
                  }
                >
                  <span>
                    {names[key]}
                    {inherited && (
                      <small className="block font-normal text-text-muted">
                        {source === "classroom" || source === "classroomAdmin"
                          ? "Disabled by "
                          : "Off in "}
                        {sources[source]}
                      </small>
                    )}
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="h-5 w-5 accent-brand-teal"
                    checked={
                      inherited && source !== "classroom"
                        ? false
                        : state.values[key]
                    }
                    disabled={
                      busy ||
                      (key !== "master" && !state.values.master) ||
                      (!!inherited && source !== "classroom")
                    }
                    onChange={(e) => void toggle(key, e.currentTarget.checked)}
                  />
                </label>
              );
            })}
        </>
      )}
    </section>
  );
}
