export const completionLabels = {
  UPCOMING: "Upcoming",
  PENDING: "Not yet submitted",
  OVERDUE: "Overdue",
  COMPLETED: "Completed",
  NOT_COMPLETED: "Not completed",
  NOT_APPLICABLE: "Not applicable",
};

export interface Completion {
  completionStatus?:
    | "UPCOMING"
    | "PENDING"
    | "OVERDUE"
    | "COMPLETED"
    | "NOT_COMPLETED"
    | "NOT_APPLICABLE";
  completedByStudent?: boolean;
  submissionEvidence?: string;
  studentSubmittedAt?: string | null;
  studentLastSubmittedAt?: string | null;
  generationMethod?: string | null;
}

export interface SubmissionStatus extends Completion {
  submitted: boolean;
  submittedAt: string | null;
}
