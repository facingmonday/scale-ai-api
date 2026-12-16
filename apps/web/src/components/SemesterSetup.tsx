import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Dialog } from "primereact/dialog";
import { CheckCircle2, Circle } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import classroomService from "../services/classroom";
import {
  buildClassroomJoinUrl,
  copyTextToClipboard,
} from "../utils/classroomJoinLink";
import type { Classroom } from "../types/classroom";

type Report = {
  steps: { name: string; done: boolean; detail: string; tab: string }[];
  checks: { key: string; message: string }[];
  capital: number;
  inviteAllowed: boolean;
  ready: boolean;
};
function Sample({ capital }: { capital: number }) {
  const [stage, setStage] = useState(0),
    [name, setName] = useState("Campus Slice"),
    [qty, setQty] = useState(50);
  return (
    <div className="space-y-4">
      <p className="text-sm text-text-muted">
        Sample data only. No seat, grade or submission will be created.
      </p>
      <h3 className="heading-md">
        {
          [
            "Create your store",
            "Opening weekend",
            "Submission receipt",
            "Review your results",
          ][stage]
        }
      </h3>
      {stage === 0 && (
        <>
          <label className="label">
            Store name
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <p>
            Starting capital{" "}
            {capital.toLocaleString("en-US", {
              style: "currency",
              currency: "USD",
            })}
          </p>
        </>
      )}
      {stage === 1 && (
        <>
          <p>
            {name} expects a rush after the game. Each pizza costs $5 to prepare
            and sells for $12.
          </p>
          <label>
            How many pizzas will you prepare? <strong>{qty}</strong>
            <input
              className="block w-full"
              type="range"
              min="1"
              max="100"
              value={qty}
              onChange={(e) => setQty(Number(e.target.value))}
            />
          </label>
        </>
      )}
      {stage === 2 && (
        <p>
          Sample receipt #001 · {name} submitted a plan for {qty} pizzas.
          Students can review their saved answers under My Submissions.
        </p>
      )}
      {stage === 3 && (
        <p>
          60 people ordered. You sold {Math.min(60, qty)} pizzas and had{" "}
          {Math.max(0, qty - 60)} left. Sample profit was $
          {Math.min(60, qty) * 12 - qty * 5}. How would you adjust your next
          order?
        </p>
      )}
      {stage > 0 && (
        <button
          className="btn-outline mr-2"
          onClick={() => setStage(stage - 1)}
        >
          Back
        </button>
      )}
      <button
        className="btn-teal"
        disabled={!name.trim()}
        onClick={() => setStage((stage + 1) % 4)}
      >
        {
          [
            "Start challenge",
            "Submit sample",
            "See example results",
            "Start over",
          ][stage]
        }
      </button>
    </div>
  );
}
export default function SemesterSetup({ classroom }: { classroom: Classroom }) {
  const { organization, activeClassroom, setNewActiveClassroom } = useAuth();
  const navigate = useNavigate();
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(false);
  const [copied, setCopied] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const id = classroom._id;
  useEffect(() => {
    const controller = new AbortController();
    classroomService
      .semester(id, false, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setReport(data);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Could not load setup. Please refresh.");
      });
    return () => controller.abort();
  }, [id, refresh]);
  async function copy() {
    if (!organization?.id) return;
    try {
      await copyTextToClipboard(buildClassroomJoinUrl(organization.id, id));
      setCopied(true);
      setReport(await classroomService.semester(id, true));
    } catch {
      setError("Check clipboard access and refresh setup.");
    }
  }
  async function schedule() {
    try {
      if (activeClassroom?._id !== id) await setNewActiveClassroom(classroom);
      navigate("/challenges/new");
    } catch {
      setError("Could not select this classroom.");
    }
  }
  return (
    <section className="card space-y-4">
      <div className="flex gap-3 items-center justify-between flex-wrap">
        <h2 className="heading-lg">Semester Setup</h2>
        <button
          className="btn-outline"
          onClick={() => {
            setError("");
            setRefresh(refresh + 1);
          }}
        >
          Refresh setup
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!report && !error && <p>Checking classroom…</p>}
      {report && (
        <>
          <div className="flex items-center gap-3">
            <progress
              className="grow accent-teal-600"
              max={report.steps.length}
              value={report.steps.filter((s) => s.done).length}
            />
            <span>
              {report.steps.filter((s) => s.done).length} of{" "}
              {report.steps.length} ready
            </span>
          </div>
          <ol className="divide-y divide-ui-border">
            {report.steps.map((step, i) => (
              <li
                className="flex items-center flex-wrap gap-3 py-4"
                key={step.name}
              >
                {step.done ? (
                  <CheckCircle2
                    className="text-brand-teal"
                    aria-label="Complete"
                  />
                ) : (
                  <Circle aria-label="Incomplete" />
                )}
                <div className="flex-1 min-w-44">
                  <strong>
                    {i + 1}. {step.name}
                  </strong>
                  <p className="text-sm text-text-muted">{step.detail}</p>
                </div>
                {step.name === "Simulation" && (
                  <Link
                    className="text-sm underline"
                    to={"/classroom/" + id + "?tab=details"}
                  >
                    Starting conditions
                  </Link>
                )}
                {step.name === "Schedule" && (
                  <button
                    className="btn-outline"
                    onClick={() => void schedule()}
                  >
                    Create challenge
                  </button>
                )}
                {step.name === "Launch" ? (
                  <button
                    className="btn-teal"
                    disabled={
                      !organization?.id ||
                      !report.inviteAllowed ||
                      !report.ready
                    }
                    onClick={() => void copy()}
                  >
                    {copied ? "Link copied" : "Copy invitation link"}
                  </button>
                ) : (
                  <Link
                    className="text-sm underline"
                    to={"/classroom/" + id + "?tab=" + step.tab}
                  >
                    {step.name === "Schedule"
                      ? "Timezone"
                      : "Review " + step.name.toLowerCase()}
                  </Link>
                )}
              </li>
            ))}
          </ol>
          {report.checks.map((c) => (
            <p key={c.key}>{c.message}</p>
          ))}
          <button className="btn-outline" onClick={() => setPreview(true)}>
            Preview as Student
          </button>
          <Dialog
            visible={preview}
            header="Preview as Student"
            style={{ width: "min(95vw,32rem)" }}
            onHide={() => setPreview(false)}
          >
            {preview && <Sample capital={report.capital} />}
          </Dialog>
        </>
      )}
    </section>
  );
}
