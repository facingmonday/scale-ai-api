import type { Completion } from "@/types/completion";
import type { BaseSchema } from "./base";
import type { Decision } from "./decision";
import type { LedgerEntry } from "./ledger";
import type { SubmissionPopulatedUser } from "./decision";
import type { Profile } from "./profile";

/**
 * Backend uses a profile-type key (e.g. "indoor", "outdoor", "food_truck") for stats grouping.
 */
export type StoreTypeKey = string;

export type ChallengePreviewCaseKind = "baseline" | "absence_penalty";

export interface ChallengePreviewTarget {
  profileTypeId: string;
  case: ChallengePreviewCaseKind;
}

export interface ChallengePreviewValue {
  key: string;
  label: string;
  description?: string;
  value: unknown;
  dataType?: string;
  format?: string | null;
}

export interface ChallengePreviewCase {
  profileTypeId: string;
  case: ChallengePreviewCaseKind;
  status: "completed" | "failed";
  inputs: {
    startingPosition: ChallengePreviewValue[];
    profile: ChallengePreviewValue[];
    challenge: ChallengePreviewValue[];
    decisions: ChallengePreviewValue[];
    outcome: ChallengePreviewValue[];
    outcomeNotes: string;
  };
  result?: {
    metrics: Record<string, unknown>;
    summary: string;
  };
  error?: {
    code: string;
    message: string;
    retryable: boolean;
  };
}

export interface ChallengePreviewResponse {
  status: "completed" | "partial";
  generatedAt: string;
  durationMs: number;
  assumptions: {
    priorState: "week_zero_defaults";
    freshRun: boolean;
    writesResults: boolean;
    punishmentLevel: "low" | "medium" | "high" | null;
  };
  metricDefinitions: Array<{
    key: string;
    label: string;
    description?: string;
    dataType: "number" | "string" | "boolean";
    format: "currency" | "count" | "units" | "percent" | "text";
    displayIn?: Record<string, boolean>;
    sortOrder?: number;
    isActive?: boolean;
  }>;
  profileTypes: Array<{
    profileType: {
      id: string;
      key: string;
      label: string;
      description: string;
    };
    cases: ChallengePreviewCase[];
  }>;
  completedCases: number;
  failedCases: number;
}

export interface TeacherDebrief {
  summary?: string;
  strongerPatterns?: string[];
  weakerPatterns?: string[];
  expectedVariation?: string[];
  suspiciousAnomalies?: string[];
  commonMistakes?: string[];
  discussionQuestions?: string[];
  suggestedInterventions?: string[];
  profileTypeSummaries?: Array<{
    key: string;
    label: string;
    participantCount: number;
    summary: string;
    strengths: string[];
    risks: string[];
    recommendedFocus: string[];
  }>;
  status: "pending" | "processing" | "completed" | "failed";
  generatedAt?: string | null;
  attempts?: number;
  error?: string | null;
}

export type ChallengeLifecycleStatus =
  "Draft" | "Scheduled" | "Open" | "Locked" | "Closed";

/**
 * Challenge model
 */
export interface Challenge extends BaseSchema, Completion {
  week?: number;
  id: string;
  classroomId: string; // Classroom ObjectId reference
  title: string;
  description: string;
  imageUrl?: string;
  simulationMode?: "direct" | "batch";
  simulationConcurrency?: number;
  processingRun?: {
    id?: string;
    mode?: "direct" | "batch";
    concurrency?: number;
    preparing?: boolean;
  };
  isPublished: boolean;
  isClosed: boolean;
  isLockedForStudents?: boolean;
  lifecycleStatus?: ChallengeLifecycleStatus;
  publishAt?: string | Date | null;
  publishMode?: "MANUAL" | "SCHEDULED";
  submissionDeadlineAt?: string | Date | null;
  closeSubmissionsAt?: string | Date | null;
  processAt?: string | Date | null;
  feedbackReleaseAt?: string | Date | null;
  feedbackReleaseMode?: "IMMEDIATE" | "DELAYED" | "MANUAL";
  isFeedbackReleased?: boolean;
  allowLateSubmissions?: boolean;
  lateSubmissionPolicy?: {
    penaltyPercentPerDay: number;
  };
  automationMode?: "MANUAL" | "FULL";
  automationStatus?: string;
  automationError?: string | null;
  automationLastCheckedAt?: string | Date | null;
  automatedProcessedAt?: string | Date | null;
  missingSubmissionPolicy?: "FORWARD_PREVIOUS" | "USE_DEFAULTS" | "SKIP";
  punishAbsentStudents?: "high" | "medium" | "low" | "none";
  decision?: Decision;
  ledgerEntry?: LedgerEntry;
  variables?: Record<string, unknown>; // Object where keys match variable definition keys and values are the challenge variable values
  stats?: ScenarioStats;
  participation?: Pick<ScenarioStats, "totalEnrolled" | "submittedCount" | "missingCount">;
  teacherDebrief?: TeacherDebrief;
}

/**
 * Challenge with populated variables (returned from API)
 */
export interface ScenarioWithVariables extends Challenge {
  variables: Record<string, unknown>;
}

/**
 * ScenarioVariableValue model
 */
export interface ScenarioVariableValue extends BaseSchema {
  challengeId: string; // Challenge ObjectId reference
  variableKey: string;
  value: string | number | boolean | object; // Mixed type
}

/**
 * Job information in stats decision
 */
export interface StatsSubmissionJob {
  _id: string;
  status: string;
  attempts: number;
  error: string | null;
  startedAt: string;
  completedAt: string;
  dryRun: boolean;
}

/**
 * Decision in challenge stats (with populated fields)
 */
export interface StatsSubmission {
  _id: string;
  classroomId: string;
  challengeId: string;
  userId: SubmissionPopulatedUser;
  submittedAt: string;
  ledgerEntryId: LedgerEntry;
  jobs: StatsSubmissionJob[];
  processingStatus: string;
  organization: string;
  createdBy: string;
  updatedBy: string;
  createdDate: string;
  updatedDate: string;
  variables: Record<string, unknown>;
  __v: number;
  profile: Profile;
}

/**
 * Dynamic metric totals/averages for profile type stats.
 * Keys correspond to MetricDefinition.key entries with dataType "number".
 */
export type StoreTypeMetricTotals = Record<string, number>;

/**
 * Winner/loser entry in profile type stats
 */
export interface StoreTypeWinnerLoser {
  decisionId: string;
  userId: SubmissionPopulatedUser;
  profile: {
    _id: string;
    shopName: string;
    profileType: StoreTypeKey;
  };
  metrics: Record<string, number>;
  primaryMetricKey: string;
  primaryMetricValue: number;
}

/**
 * Statistics for a specific profile type
 */
export interface StoreTypeStat {
  profileType: StoreTypeKey;
  count: number;
  totals: StoreTypeMetricTotals;
  averages: StoreTypeMetricTotals;
  winners: StoreTypeWinnerLoser[];
  losers: StoreTypeWinnerLoser[];
}

/**
 * Missing decision user info
 */
export interface MissingSubmissionUser {
  _id: string;
  clerkUserId: string;
  firstName: string;
  lastName: string;
  maskedEmail: string;
  email: string;
}

/**
 * Challenge statistics object
 */
export interface ScenarioStats {
  decisions: StatsSubmission[];
  storeTypeStats: Record<StoreTypeKey, StoreTypeStat>;
  metricDefinitions?: import("./metric").MetricDefinition[];
  totalEnrolled: number;
  submittedCount: number;
  missingCount: number;
  missingSubmissions: MissingSubmissionUser[];
}
