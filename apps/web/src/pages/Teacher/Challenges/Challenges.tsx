import { DueDate, DueSort, byDue, type DueOrder } from "../../../components/DueDate";
import { ProgressCounts, useCompletionReport } from "@/components/ClassroomCompletion";
import React, { useCallback, useEffect, useRef, useState } from "react";
import BasicLayout from "../../../components/Layouts/BasicLayout";
import { useAuth } from "../../../context/AuthContext";
import challengeService from "../../../services/challenge";
import outcomeService from "../../../services/outcome";
import { useGlobalContext } from "../../../context/GlobalContext";
import { useNavigate } from "react-router-dom";
import LoadingOverlay from "../../../components/LoadingOverlay";
import ChallengeCreateWithAI from "../../../components/ChallengeCreateWithAI";
import ChallengeCreateWizard from "../../../components/ChallengeCreateWizard";
import ChallengeScheduleOverview from "../../../components/ChallengeScheduleOverview";
import { classroomTimezone, matchesScheduleFilter } from "../../../utils/challengeCalendar";
import type { ChallengeScheduleFilter, ChallengeScheduleItem } from "../../../utils/challengeCalendar";

type ScenarioListItem = ChallengeScheduleItem;

const formatDateTime = (value: string | Date | null | undefined, timezone: string) => {
  if (!value) return "Not scheduled";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "Not scheduled";
  return date.toLocaleString(undefined, { timeZone: timezone });
};

const formatAutomationStatus = (status?: string) => {
  const labels: Record<string, string> = {
    UNSCHEDULED: "Unscheduled",
    SCHEDULED: "Scheduled",
    PUBLISHED: "Published",
    PROCESSING: "Calculating Results",
    COMPLETED: "Completed",
    BLOCKED: "Blocked",
    FAILED: "Failed",
    DRAFT: "Draft",
    acceptingSubmissions: "Open",
    submissionsClosed: "Closed",
    queuedForProcessing: "Calculating Results",
    processing: "Calculating Results",
    processed: "Processed",
    feedbackReleased: "Released",
  };
  if (!status) return "Unscheduled";
  return labels[status] ?? status;
};

const getServiceErrorMessage = (error: unknown, fallback: string) => {
  if (typeof error !== "object" || error === null || !("response" in error)) {
    return fallback;
  }

  const response = (
    error as { response?: { data?: { error?: unknown } } }
  ).response;

  return typeof response?.data?.error === "string"
    ? response.data.error
    : fallback;
};

const Challenges: React.FC = () => {
  const { activeClassroom } = useAuth();
  const globalContext = useGlobalContext();
  const [loadedChallenges, setScenarios] = useState<ScenarioListItem[]>([]);
  const [loadedClassroomId, setLoadedClassroomId] = useState<string | null>(null);
  const completion = useCompletionReport(activeClassroom?._id,false,loadedChallenges);
  const challenges = loadedClassroomId === activeClassroom?._id ? loadedChallenges : [];
  const [isLoading, setIsLoading] = useState(Boolean(activeClassroom?._id));
  const [isAICreateOpen, setIsAICreateOpen] = useState(false);
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const requestSequence = useRef(0);
  const [filterSelection, setFilterSelection] = useState<{ classroomId: string; value: ChallengeScheduleFilter }>({ classroomId: "", value: "all" });
  const scheduleFilter = filterSelection.classroomId === activeClassroom?._id ? filterSelection.value : "all";
  const visibleChallenges = challenges.filter((challenge) => matchesScheduleFilter(challenge, scheduleFilter));
  const [order,setOrder] = useState<DueOrder>("asc");
  const timezone = classroomTimezone(activeClassroom?.automationSettings?.timezone);

  const handleProcessNow = async (challengeId: string) => {
    try {
      globalContext?.showToast?.("Initiating calculation...", "loading");
      await outcomeService.approveOutcome(challengeId);
      globalContext?.showToast?.(
        "Outcome processing queued successfully",
        "success",
      );
      void fetchScenarios();
    } catch (e: unknown) {
      console.error("Failed to process outcome:", e);
      globalContext?.showToast?.(
        getServiceErrorMessage(e, "Failed to process outcome"),
        "error",
      );
    }
  };

  const handleReleaseFeedback = async (challengeId: string) => {
    try {
      globalContext?.showToast?.("Releasing feedback...", "loading");
      await challengeService.releaseFeedback(challengeId);
      globalContext?.showToast?.(
        "Feedback released and students notified",
        "success",
      );
      void fetchScenarios();
    } catch (e: unknown) {
      console.error("Failed to release feedback:", e);
      globalContext?.showToast?.(
        getServiceErrorMessage(e, "Failed to release feedback"),
        "error",
      );
    }
  };

  const renderTimeline = (status?: string) => {
    const stages = [
      { key: "SCHEDULED", label: "Scheduled" },
      { key: "acceptingSubmissions", label: "Open" },
      { key: "submissionsClosed", label: "Closed" },
      { key: "processing", label: "Calculating" },
      { key: "feedbackReleased", label: "Released" },
    ];

    let activeIndex = -1;
    const lowerStatus = (status || "").toLowerCase();

    if (status === "SCHEDULED") activeIndex = 0;
    else if (status === "acceptingSubmissions") activeIndex = 1;
    else if (status === "submissionsClosed") activeIndex = 2;
    else if (["queuedforprocessing", "processing"].includes(lowerStatus))
      activeIndex = 3;
    else if (["processed", "feedbackreleased"].includes(lowerStatus))
      activeIndex = 4;

    return (
      <div
        className="mt-5 w-full rounded-xl border border-ui-border bg-ui-surface-hover/60 px-3 py-4 sm:px-5"
        aria-label="Challenge progress"
      >
        <div className="challenge-progress-stages">
          {stages.map((stage, idx) => {
            const isCompleted = idx < activeIndex;
            const isActive = idx === activeIndex;

            return (
              <div key={stage.key} className="challenge-progress-stage">
                <div
                  className={`flex size-7 items-center justify-center rounded-full text-[11px] font-bold transition-colors ${
                    isCompleted
                      ? "bg-brand-teal text-text-primary shadow-sm"
                      : isActive
                        ? "bg-brand-blue text-white shadow-sm ring-4 ring-brand-blue/20"
                        : "border-2 border-ui-border bg-ui-surface text-text-muted"
                  }`}
                  aria-current={isActive ? "step" : undefined}
                >
                  {isCompleted ? "✓" : idx + 1}
                </div>
                <span
                  className={`mt-2 text-[10px] font-medium sm:text-xs ${
                    isActive
                      ? "font-semibold text-brand-teal"
                      : isCompleted
                        ? "text-text-secondary"
                        : "text-text-muted"
                  }`}
                >
                  {stage.label}
                </span>
                {idx < stages.length - 1 && (
                  <div
                    className={`challenge-progress-connector ${
                      idx < activeIndex
                        ? "bg-brand-teal"
                        : "bg-ui-border"
                    }`}
                    aria-hidden="true"
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  const fetchScenarios = useCallback(async () => {
    const classroomId = activeClassroom?._id;
    if (!classroomId) return;
    const request = ++requestSequence.current;

    setIsLoading(true);
    setError(null);
    try {
      const response = await challengeService.getAll(classroomId, "admin");
      if (request !== requestSequence.current) return;
      const list = (response?.data ?? response ?? []) as ScenarioListItem[];
      setScenarios(Array.isArray(list) ? list : []);
      setLoadedClassroomId(classroomId);
    } catch (err) {
      if (request !== requestSequence.current) return;
      console.error("Failed to fetch challenges:", err);
      setError("Failed to load challenges");
    } finally {
      if (request === requestSequence.current) setIsLoading(false);
    }
  }, [activeClassroom?._id]);

  useEffect(() => {
    if (activeClassroom?._id) {
      void fetchScenarios();
    }
    return () => { requestSequence.current += 1; };
  }, [activeClassroom?._id, fetchScenarios]);

  if (error) {
    return (
      <BasicLayout constrainWidth>
        <div className="page">
          <div className="container">
            <h1 className="heading-xl mb-6">Teacher Challenges</h1>
            <div className="card text-center">
              <p className="text-red-400 mb-4">{error}</p>
              <button
                onClick={() => void fetchScenarios()}
                className="btn-teal"
              >
                Try Again
              </button>
            </div>
          </div>
        </div>
      </BasicLayout>
    );
  }

  return (
    <BasicLayout constrainWidth>
      <LoadingOverlay loading={Boolean(activeClassroom?._id) && isLoading} />
      <div className="page">
        <div className="container w-full">
          <div className="mb-6">
            <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="heading-xl">Teacher Challenges</h1>
              <button type="button" className="btn-outline" onClick={()=>navigate("/completion")}>View class completion</button>
            </div>
            <p className="mt-2 text-sm text-text-secondary">Plan your classroom schedule and manage each challenge.</p>
          </div>

          {activeClassroom?._id && (
            <ChallengeScheduleOverview
              key={`${activeClassroom._id}:${timezone}`}
              classroomId={activeClassroom._id}
              timezone={timezone}
              challenges={challenges}
              loading={isLoading}
              filter={scheduleFilter}
              onFilter={(value) => setFilterSelection({ classroomId: activeClassroom._id, value })}
              onCreateWithAI={() => setIsAICreateOpen(true)}
              onCreateWithWizard={() => setIsWizardOpen(true)}
              onRefresh={() => void fetchScenarios()}
            />
          )}

          {challenges.length === 0 ? (
            <div className="card text-center py-12">
              <svg
                className="w-16 h-16 mx-auto mb-4 text-text-muted"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                />
              </svg>
              <h2 className="heading-lg mb-2">No Challenges Yet</h2>
              <p className="text-text-muted mb-6">
                Get started by creating your first challenge for this class.
              </p>
              <button
                className="btn-teal"
                onClick={() => navigate("/challenges/new")}
                disabled={!activeClassroom?._id}
              >
                Create Your First Challenge
              </button>
            </div>
          ) : (
            <div className="flex w-full flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="heading-md">{({ all: "All challenges", open: "Open challenges", scheduled: "Scheduled challenges", drafts: "Draft challenges", review: "Challenges needing review" })[scheduleFilter]} ({visibleChallenges.length})</h2>
                <DueSort value={order} onChange={setOrder} />
                {scheduleFilter !== "all" && <button type="button" className="text-sm font-medium text-text-brand hover:underline" onClick={() => setFilterSelection({ classroomId: activeClassroom?._id || "", value: "all" })}>Show all challenges</button>}
              </div>
              {visibleChallenges.length === 0 && <div className="card text-sm text-text-secondary">No challenges match this status.</div>}
                  {[...visibleChallenges]
                    .sort(byDue(order))
                    .map((challenge) => {
                      const id = challenge._id || challenge.id || "";
                      const counts = completion.report?.challenges.find(c=>c.id===id);
                      const title =
                        challenge.title ||
                        challenge.name ||
                        "Untitled challenge";

                      const showProcessNow =
                        challenge.isPublished &&
                        !challenge.isClosed &&
                        ![
                          "queuedForProcessing",
                          "processing",
                          "processed",
                          "feedbackReleased",
                        ].includes(challenge.automationStatus || "");
                      const showReleaseFeedback =
                        challenge.isClosed &&
                        !challenge.isFeedbackReleased &&
                        challenge.automationStatus === "processed";

                      return (
                        <article
                          key={`calendar-${id}`}
                          className="w-full cursor-pointer overflow-hidden rounded-xl border border-ui-border bg-ui-surface text-left transition-[border-color,box-shadow] hover:border-brand-blue/60 hover:shadow-xs"
                          onClick={() => id && navigate(`/challenges/${id}`)}
                        >
                          <div className="p-4 sm:p-5">
                            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                              <div className="min-w-0 flex-1">
                                <DueDate challenge={challenge} zone={timezone} detailed />
                                <div className="text-base font-semibold text-text-primary sm:text-lg">
                                  {title}
                                </div>
                                {counts && <button type="button" className="mt-2 text-left hover:underline"
                                  onClick={(e)=>{e.stopPropagation();navigate(`/completion?challenge=${id}${counts.missed?"&status=missed":""}`);}}>
                                  <ProgressCounts counts={counts} />
                                </button>}
                                <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-text-muted">
                                  <span className="flex items-center gap-1.5">
                                    <i
                                      className="pi pi-calendar text-xs"
                                      aria-hidden="true"
                                    />
                                    {challenge.publishMode === "SCHEDULED"
                                      ? `Opens ${formatDateTime(challenge.publishAt, timezone)}`
                                      : "Opens when published"}
                                  </span>
                                </div>
                              </div>
                              <div className="flex shrink-0 flex-wrap gap-2 sm:justify-end">
                                <span className="badge badge-muted">
                                  {challenge.publishMode === "SCHEDULED"
                                    ? "Scheduled opening"
                                    : "Manual opening"}
                                </span>
                                <span className="badge badge-muted">
                                  {challenge.automationMode === "FULL"
                                    ? "Full automation"
                                    : "Instructor controlled"}
                                </span>
                                <span
                                  className={`badge ${
                                    challenge.automationStatus ===
                                    "feedbackReleased"
                                      ? "badge-success"
                                      : challenge.automationStatus === "FAILED"
                                        ? "badge-danger"
                                        : challenge.automationStatus ===
                                            "BLOCKED"
                                          ? "badge-warning"
                                          : "badge-muted"
                                  }`}
                                >
                                  {formatAutomationStatus(
                                    challenge.automationStatus,
                                  )}
                                </span>
                              </div>
                            </div>

                            {challenge.automationStatus === "BLOCKED" && (
                              <div className="mt-4 flex max-w-fit items-center gap-1.5 rounded-md border border-yellow-400/20 bg-yellow-400/10 px-2.5 py-1 text-xs text-yellow-500">
                                <i className="pi pi-exclamation-triangle" />
                                <span>
                                  Outcome Required: {challenge.automationError}
                                </span>
                              </div>
                            )}

                            {challenge.automationStatus === "FAILED" && (
                              <div className="mt-4 flex max-w-fit items-center gap-1.5 rounded-md border border-red-400/20 bg-red-400/10 px-2.5 py-1 text-xs text-red-400">
                                <i className="pi pi-times-circle" />
                                <span>
                                  Automation Failed: {challenge.automationError}
                                </span>
                              </div>
                            )}

                            {renderTimeline(challenge.automationStatus)}
                          </div>

                          <div
                            className="flex flex-wrap items-center justify-end gap-2 border-t border-ui-border bg-ui-muted/25 px-4 py-3 sm:px-5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {showProcessNow && (
                              <button
                                type="button"
                                className="btn-teal px-3 py-1.5 text-xs font-semibold"
                                onClick={() =>
                                  id && void handleProcessNow(id)
                                }
                              >
                                Process Now
                              </button>
                            )}
                            {showReleaseFeedback && (
                              <button
                                type="button"
                                className="btn-teal px-3 py-1.5 text-xs font-semibold"
                                onClick={() =>
                                  id && void handleReleaseFeedback(id)
                                }
                              >
                                Release Feedback
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn-outline px-3 py-1.5 text-xs font-semibold"
                              onClick={() =>
                                id && navigate(`/challenges/${id}`)
                              }
                            >
                              Extend Deadline
                            </button>
                          </div>
                        </article>
                      );
                    })}
            </div>
          )}
        </div>
      </div>
      {activeClassroom?._id && (
        <ChallengeCreateWizard
          key={activeClassroom._id}
          visible={isWizardOpen}
          classroomId={activeClassroom._id}
          onHide={() => setIsWizardOpen(false)}
          onSuccess={(challengeId) => navigate(`/challenges/${challengeId}`)}
        />
      )}
      {activeClassroom?._id && (
        <ChallengeCreateWithAI
          visible={isAICreateOpen}
          classroomId={activeClassroom._id}
          onHide={() => setIsAICreateOpen(false)}
          onSuccess={(challengeId) => navigate(`/challenges/${challengeId}`)}
        />
      )}
    </BasicLayout>
  );
};

export default Challenges;
