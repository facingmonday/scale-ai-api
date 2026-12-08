export interface Completion {
  completionStatus?:
    | "UPCOMING"
    | "PENDING"
    | "OVERDUE"
    | "COMPLETED"
    | "NOT_COMPLETED"
    | "NOT_APPLICABLE";
  completedByStudent?: boolean;
  studentSubmittedAt?: string | null;
  studentLastSubmittedAt?: string | null;
  generationMethod?: string | null;
}

export interface SubmissionStatus extends Completion {
  submitted: boolean;
  submittedAt: string | null;
}
