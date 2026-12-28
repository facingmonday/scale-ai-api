import { useEffect, useState } from "react";
import { schoolRequest, requestMessage } from "@/services/platform";
import vault from "@/services/vault";
import { toolNames } from "../utils/teachingTools";

type Tool = keyof typeof toolNames;
interface Resource {
  _id: string;
  title: string;
  name: string;
}
interface Material extends Resource {
  teachingTool: Tool | "resource";
  outdated?: boolean;
}
interface Listing {
  files: Material[];
  status: Record<Tool, string>;
  complete: boolean;
}

const messages: Record<string, string> = {
  failed: "Generation failed. You can retry.",
  empty: "No class results are available to discuss.",
  working: "Preparing file…",
  pending: "Queued for generation…",
  off: "Generation is off.",
  outdated: "Results changed.",
};

export default function TeachingFiles({
  classroom,
  challenge,
}: {
  classroom: string;
  challenge: string;
}) {
  const path = "/teaching-tools/" + challenge;
  const [listing, setListing] = useState<Listing>();
  const [options, setOptions] = useState<Resource[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    async function load() {
      try {
        const result = await schoolRequest<Listing>(
          path,
          "GET",
          undefined,
          undefined,
          classroom,
        );
        if (!current) return;
        setListing(result);
        if (
          Object.values(result.status).some(
            (s) => s === "pending" || s === "working",
          )
        ) {
          timer = window.setTimeout(load, 5000);
        }
      } catch (err) {
        if (current) setError(requestMessage(err));
      }
    }
    void load();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [path, classroom, revision]);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      refresh((n) => n + 1);
    } catch (err) {
      setError(requestMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const resource = (id: string, method = "POST") =>
    schoolRequest(
      path + "/resources/" + id,
      method,
      undefined,
      undefined,
      classroom,
    );
  const download = (file: Material) => (
    <button
      type="button"
      className="btn-teal"
      disabled={busy}
      aria-label={"Download " + file.title}
      onClick={() =>
        void act(() => vault.downloadFile(classroom, file._id, file.name))
      }
    >
      <i aria-hidden className="pi pi-download mr-2" />
      Download
    </button>
  );

  return (
    <section className="card space-y-4" aria-label="Challenge files">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h2 className="heading-md">Files</h2>
        <span className="text-sm text-text-muted">
          <i className="pi pi-lock mr-2" />
          Teachers only · Classroom Vault
        </span>
      </div>
      {error && (
        <p role="alert" className="text-red-500 text-sm">
          {error}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setError("");
              refresh((n) => n + 1);
            }}
          >
            Refresh
          </button>
        </p>
      )}
      {!listing && !error && <p role="status">Loading files…</p>}
      {listing && (
        <>
          {(Object.keys(toolNames) as Tool[]).map((tool) => {
            const file = listing.files.find((f) => f.teachingTool === tool);
            const state = listing.status[tool];
            const canGenerate =
              listing.complete &&
              !["off", "pending", "working", "empty"].includes(state);
            return (
              <div
                key={tool}
                className="flex items-center gap-3 flex-wrap pt-4 border-t border-ui-border"
              >
                <i
                  aria-hidden
                  className={
                    "text-2xl text-brand-teal pi " +
                    (tool === "debrief" ? "pi-desktop" : "pi-file-pdf")
                  }
                />
                <div className="flex-1 min-w-40">
                  <h3 className="font-medium">{toolNames[tool]}</h3>
                  <div
                    className="text-sm text-text-muted break-words"
                    aria-live="polite"
                  >
                    {file && <p>{file.name}</p>}
                    {file?.outdated && state !== "outdated" && (
                      <p>Results changed since this file was saved.</p>
                    )}
                    {messages[state] && <p>{messages[state]}</p>}
                  </div>
                </div>
                {canGenerate && (
                  <button
                    type="button"
                    className="btn-outline"
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        schoolRequest(
                          path + "/generate/" + tool,
                          "POST",
                          {},
                          undefined,
                          classroom,
                        ),
                      )
                    }
                  >
                    {state === "failed"
                      ? "Retry"
                      : file
                        ? "Regenerate"
                        : "Generate"}
                  </button>
                )}
                {file && download(file)}
              </div>
            );
          })}
          {listing.files
            .filter((f) => f.teachingTool === "resource")
            .map((file) => (
              <div
                key={file._id}
                className="flex flex-wrap items-center gap-3 pt-4 border-t border-ui-border"
              >
                <span className="flex-1 break-words">
                  {file.title || file.name}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  className="btn-outline"
                  onClick={() => void act(() => resource(file._id, "DELETE"))}
                >
                  Detach
                </button>
                {download(file)}
              </div>
            ))}
          <div className="flex flex-wrap items-center gap-3 pt-4 border-t border-ui-border">
            <button
              type="button"
              className="btn-outline"
              disabled={busy}
              onClick={() =>
                void act(async () =>
                  setOptions(
                    await schoolRequest<Resource[]>(
                      path + "/resources",
                      "GET",
                      undefined,
                      undefined,
                      classroom,
                    ),
                  ),
                )
              }
            >
              Attach from Vault
            </button>
            <label className="btn-outline cursor-pointer focus-within:ring-2">
              Upload private file
              <input
                type="file"
                className="sr-only"
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  void act(async () => {
                    const form = new FormData();
                    form.append("visibility", "teachers");
                    form.append("file", file);
                    const uploaded = await vault.uploadFile(classroom, form);
                    await resource(uploaded.data._id);
                    setOptions(undefined);
                  });
                }}
              />
            </label>
            {options &&
              (options.length ? (
                <select
                  aria-label="Private Vault file"
                  className="bg-ui-surface border border-ui-border p-2 rounded-lg max-w-full"
                  disabled={busy}
                  value=""
                  onChange={(event) => {
                    const id = event.target.value;
                    void act(async () => {
                      await resource(id);
                      setOptions(undefined);
                    });
                  }}
                >
                  <option value="" disabled>
                    Choose a private file
                  </option>
                  {options.map((file) => (
                    <option key={file._id} value={file._id}>
                      {file.title || file.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-sm text-text-muted">
                  No other private files available.
                </span>
              ))}
          </div>
        </>
      )}
    </section>
  );
}
