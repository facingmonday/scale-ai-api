import type { Completion } from "@/types/completion";
import axios from "axios";
import TokenHandler from "./base";
import { API_HOST, API_VERSION } from "../config";
import type { MetricDefinition } from "../types/metric";
import type { StudentActivityEvent } from "./studentActivity";
import { authenticatedRequest } from "./authenticatedRequest";

export const PARTICIPATION_LABELS = {
  MANUAL: "Manual",
  DEFAULTS: "Defaults used",
  FORWARDED_PREVIOUS: "Forwarded",
  AI: "AI generated",
  AI_FALLBACK: "AI fallback",
  SKIPPED: "Skipped",
  PENDING: "Awaiting submission",
  MISSING: "No decision recorded",
  UNKNOWN: "Method not recorded",
  NOT_APPLICABLE: "Not applicable",
} as const;
export type ParticipationStatus = keyof typeof PARTICIPATION_LABELS;
export interface ChallengeActivityRow extends Completion {
  challengeId: string;
  title: string;
  week: number;
  decisionId: string | null;
  ledgerId: string | null;
  method: string | null;
  status: ParticipationStatus;
  label: string;
  inferred: boolean;
  explanation: string | null;
  lifecycle: "Open" | "Locked" | "Closed";
  processingStatus: string | null;
  dueAt: string | null;
  openedAt: string | null;
  closedAt: string | null;
  scheduledOpenAt: string | null;
  scheduledCloseAt: string | null;
  firstViewedAt: string | null;
  lastViewedAt: string | null;
  studentSubmittedAt: string | null;
  decisionCreatedAt: string | null;
  recordedSubmissionCount: number;
  isPublished: boolean;
  isClosed: boolean;
  outcomeSet: boolean;
  feedbackReleased: boolean;
  summary: Array<{ label: string; value: unknown }>;
  answerCount: number;
}
export interface ChallengeActivityDetail extends ChallengeActivityRow {
  description: string;
  resultNarrative: string;
  defaultsSource: "captured" | "current";
  answers: Array<{
    key: string;
    scope: string;
    label: string;
    value: unknown;
    defaultValue: unknown;
  }>;
  timeline: StudentActivityEvent[];
  hasOlderActivity: boolean;
}
export interface ChallengeActivityReport {
  classroomId: string;
  studentId: string;
  classroomName: string;
  timezone: string;
  rows: ChallengeActivityRow[];
  summary: {
    total: number;
    counts: Record<ParticipationStatus, number>;
    inferredSkipped: number;
  };
  metricDefinitions: MetricDefinition[];
  ledger: {
    entries: Array<{ id: string; metrics: Record<string, unknown> }>;
    initial: { metrics: Record<string, unknown> } | null;
    unreleasedCount: number;
    updatedAt: string | null;
  };
}
const base = `${API_HOST}/${API_VERSION}`;
export async function getChallengeActivity(
  classroomId: string,
  studentId: string,
  signal: AbortSignal,
): Promise<ChallengeActivityReport> {
  const response = await axios.get(
    `${base}/admin/students/${encodeURIComponent(studentId)}/challenge-activity`,
    {
      headers: await TokenHandler.getHeaders({ signal }),
      params: { classroomId },
      signal,
      timeout: 15000,
    },
  );
  return response.data;
}
export async function getChallengeActivityDetail(
  classroomId: string,
  studentId: string,
  challengeId: string,
  signal: AbortSignal,
): Promise<ChallengeActivityDetail> {
  const response = await axios.get(
    `${base}/admin/students/${encodeURIComponent(studentId)}/challenge-activity/${encodeURIComponent(challengeId)}`,
    {
      headers: await TokenHandler.getHeaders({ signal }),
      params: { classroomId },
      signal,
      timeout: 15000,
    },
  );
  return response.data.data;
}
export async function recordChallengeView(
  challengeId: string,
  signal: AbortSignal,
): Promise<void> {
  await authenticatedRequest(
    (headers) =>
      axios.post(
        `${base}/student/challenges/${encodeURIComponent(challengeId)}/view`,
        {},
        { headers, signal, timeout: 10000 },
      ),
    signal,
  );
}
