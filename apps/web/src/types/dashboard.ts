import type { ScenarioWithVariables } from "./challenge";
import type { Profile } from "./profile";
import type { MetricDefinition } from "./metric";
import type { StudentResultExplanation } from "./ledger";

/**
 * Class Dashboard Response
 */

interface DashboardBase {
  className: string;
  classDescription: string;
}
export interface LeaderboardMetric {
  key: string;
  label: string;
  format: import("./metric").MetricFormat;
  aggregation?: import("./metric").MetricAggregation;
  leaderboardSortDirection?: import("./metric").LeaderboardSortDirection;
  isPrimaryLeaderboardMetric?: boolean;
}

export interface LeaderboardEntry {
  _id?: string;
  userId: string;
  profileId: string;
  profileName: string;
  metricTotal: number;
  studentId?: string;
  rank?: number;
  isTied?: boolean;
}

export interface LeaderboardCategory {
  metric: LeaderboardMetric;
  direction: "asc" | "desc";
  entries: LeaderboardEntry[];
}

export interface StudentLeaderboardEntry {
  profileName: string;
  metricTotal: number;
  rank: number;
  isTied: boolean;
  isSelf: boolean;
}

export interface StudentLeaderboardCategory {
  metric: LeaderboardMetric;
  direction: "asc" | "desc";
  entries: StudentLeaderboardEntry[];
  /** Only populated when the viewer is ranked outside the five displayed rows. */
  ownEntry: StudentLeaderboardEntry | null;
}

export interface AdminDashboardResponse extends DashboardBase {
  isActive: boolean;
  students: number;
  eligibleStudents?: number;
  activeScenario: ScenarioWithVariables | null;
  submissionsCompleted: number;
  leaderboardTop10: LeaderboardEntry[];
  leaderboardMetric: LeaderboardMetric | null;
  leaderboards: LeaderboardCategory[];
  metricDefinitionCount: number;
  pendingApprovals: number;
}

/**
 * Student Dashboard Response
 *
 * This reflects the data the Student Dashboard page needs:
 * - Profile summary (for StoreHeader)
 * - Current challenge + decision status (for CurrentScenarioCard)
 */
export interface StudentDashboardResponse extends DashboardBase {
  profile: Profile | null;
  activeScenario: ScenarioWithVariables | null;
  decision: unknown | null;
  submissionStatus: import("./completion").SubmissionStatus | null;
  metricDefinitions: MetricDefinition[];
  latestResult: StudentDashboardResult | null;
  recentResults: StudentDashboardResult[];
  completedChallengeCount: number;
  classStatistics: StudentClassStatistics | null;
  leaderboards: StudentLeaderboardCategory[];
}

export interface StudentDashboardResult {
  challengeId: string;
  title: string;
  week: number;
  completedAt?: string | Date;
  metrics: Record<string, unknown>;
  summary: string;
  randomEvent?: string | null;
  outcomeNotes?: string;
  resultExplanation?: StudentResultExplanation;
}

export interface StudentClassStatistics {
  challengeId: string;
  title: string;
  participantCount: number;
  rank: number | null;
  averages: Record<string, number>;
  studentMetrics: Record<string, unknown>;
  leaderboardMetric: LeaderboardMetric | null;
}

/**
 * Backwards-compatible alias (older code referenced this name).
 */
export type ClassDashboard = AdminDashboardResponse;

/**
 * Roster Entry
 */
export interface RosterEntry {
  enrollmentId: string;
  userId: string;
  clerkUserId: string;
  displayName: string;
  firstName: string;
  lastName: string;
  role: "admin" | "member";
  joinedAt: Date;
}
