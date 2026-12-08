import {
  DueDate,
  DueSort,
  byDue,
  type DueOrder,
} from "../../../components/DueDate";
import { StudentCompletion } from "@/components/CompletionBadge";
import React, { useEffect, useState, useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import BasicLayout from "../../../components/Layouts/BasicLayout";
import { useAuth } from "../../../context/AuthContext";
import challengeService from "../../../services/challenge";
import type { Challenge } from "../../../types/challenge";
import type { LedgerEntry } from "../../../types/ledger";
import {
  CompletionTabs,
  matchesGroup,
  type Group,
} from "../../../components/CompletionTabs";
import LoadingOverlay from "../../../components/LoadingOverlay";
import MetricsKpiRow from "../../../components/Metrics/MetricsKpiRow";

const Challenges: React.FC = () => {
  const { activeClassroom } = useAuth();
  return <ClassChallenges key={activeClassroom?._id} />;
};

const ClassChallenges: React.FC = () => {
  const { activeClassroom, userRole } = useAuth();
  const navigate = useNavigate();
  const [challenges, setScenarios] = useState<Challenge[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [params, setParams] = useSearchParams();
  const selected = params.get("status");
  const group: Group =
    selected === "missed" ||
    selected === "outstanding" ||
    selected === "completed"
      ? selected
      : "all";
  const setGroup = (value: Group) =>
    setParams(value === "all" ? {} : { status: value }, { replace: true });
  const [order, setOrder] = useState<DueOrder>("asc");
  const visible = challenges
    .filter((c) => matchesGroup(c.completionStatus, group))
    .sort(byDue(order));
  const [error, setError] = useState<string | null>(null);

  const fetchScenarios = useCallback(async () => {
    if (!activeClassroom?._id) return;

    setIsLoading(true);
    setError(null);
    try {
      const response = await challengeService.getAll(
        activeClassroom._id,
        userRole === "org:admin" ? "admin" : "student",
      );
      setScenarios(
        (response.data || response || []).filter(
          (c: Challenge) => c.week !== 0,
        ),
      );
    } catch (err) {
      console.error("Failed to fetch challenges:", err);
      setError("Failed to load challenges");
    } finally {
      setIsLoading(false);
    }
  }, [activeClassroom?._id, userRole]);

  useEffect(() => {
    if (activeClassroom?._id) {
      void fetchScenarios();
    }
  }, [activeClassroom?._id, fetchScenarios]);

  const getScenarioId = (challenge: Challenge) => {
    return challenge._id || (challenge as Challenge & { id?: string }).id || "";
  };

  const handleScenarioClick = (challenge: Challenge) => {
    const id = getScenarioId(challenge);
    if (id) {
      navigate(`/challenges/${id}`);
    }
  };

  const renderLedgerSummary = (ledgerEntry: LedgerEntry) => {
    const metricDefinitions = activeClassroom?.metricDefinitions ?? [];
    return (
      <div className="ml-2 mt-3 pt-3 border-t border-ui-border">
        <h4 className="text-lg text-text-primary font-semibold mb-2">
          Results
        </h4>
        <MetricsKpiRow entry={ledgerEntry} definitions={metricDefinitions} />
        {ledgerEntry.summary && (
          <div className="mt-3">
            <div className="text-text-muted text-md mb-1">Summary</div>
            <div className="text-md text-text-muted line-clamp-2">
              {ledgerEntry.summary}
            </div>
          </div>
        )}
      </div>
    );
  };

  if (error) {
    return (
      <BasicLayout>
        <div className="page">
          <div className="container">
            <h1 className="heading-xl mb-6">Student Challenges</h1>
            <div className="card text-center">
              <p className="text-red-400 mb-4">{error}</p>
              <button onClick={fetchScenarios} className="btn-teal">
                Try Again
              </button>
            </div>
          </div>
        </div>
      </BasicLayout>
    );
  }

  return (
    <BasicLayout>
      <LoadingOverlay loading={isLoading} />
      <div className="page">
        <div className="container">
          <div className="mb-6">
            <p className="text-sm text-text-muted">{activeClassroom?.name}</p>
            <h1 className="heading-xl mb-3">My challenges</h1>
            {challenges.length > 0 && (
              <>
                <p className="mb-4 text-sm text-text-secondary">
                  Only challenges you submitted count as completed. You can
                  receive simulation results even if you missed a challenge.
                </p>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <CompletionTabs
                    group={group}
                    onChange={setGroup}
                    statuses={challenges.map((c) => c.completionStatus)}
                  />
                  <DueSort value={order} onChange={setOrder} />
                </div>
              </>
            )}
          </div>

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
              <p className="text-text-muted">
                There are no challenges available for this class yet. Check back
                later!
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {!visible.length && (
                <p role="status" className="card">
                  {group === "missed"
                    ? "You haven’t missed any challenges."
                    : "No challenges match this filter."}
                </p>
              )}
              {visible.map((challenge) => {
                const challengeId = getScenarioId(challenge);
                const ledgerEntry = challenge.ledgerEntry as
                  | LedgerEntry
                  | undefined;

                return (
                  <article
                    key={challengeId}
                    className={`card ${challenge.completionStatus === "NOT_COMPLETED" ? "border-l-4 border-l-red-500" : ""}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <DueDate
                          challenge={challenge}
                          zone={activeClassroom?.automationSettings?.timezone}
                          detailed
                        />
                        <h2 className="heading-md">
                          {challenge.title || "Untitled challenge"}
                        </h2>
                        <StudentCompletion
                          data={challenge}
                          method={challenge.decision?.generation?.method}
                        />
                      </div>
                      <button
                        type="button"
                        className="btn-outline"
                        onClick={() => handleScenarioClick(challenge)}
                      >
                        {matchesGroup(challenge.completionStatus, "outstanding")
                          ? "Complete challenge"
                          : challenge.completedByStudent
                            ? "Review submission"
                            : "View challenge"}
                      </button>
                    </div>
                    {challenge.description && (
                      <p className="line-clamp-2 text-sm text-text-muted">
                        {challenge.description}
                      </p>
                    )}
                    {ledgerEntry && (
                      <details className="mt-3">
                        <summary className="cursor-pointer text-sm font-medium text-brand-blue">
                          Simulation results
                        </summary>
                        {renderLedgerSummary(ledgerEntry)}
                      </details>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </BasicLayout>
  );
};

export default Challenges;
