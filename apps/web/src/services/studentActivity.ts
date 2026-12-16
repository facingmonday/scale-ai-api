import axios from "axios";
import TokenHandler from "./base";
import { API_HOST, API_VERSION } from "../config";

export type SubmissionEntry = {
  at: string;
  action: string;
  source: string;
  actor?: string;
  method?: string;
  reason?: string;
  points?: number | null;
  title: string;
  id?: string;
  challengeId?: string;
  receipt?: string;
  delivery?: string;
  historical?: boolean;
  answers?: StudentActivityEvent["answers"];
};
export type SubmissionHistory = {
  timezone: string;
  entries: SubmissionEntry[];
  first?: string;
  latest?: string;
  evidence?: string;
};
export async function fetchSubmissions(
  classroomId: string,
  signal: AbortSignal,
  teacher?: { userId: string; challengeId: string },
): Promise<SubmissionHistory> {
  const path = teacher
    ? "/admin/students/" +
      encodeURIComponent(teacher.userId) +
      "/submissions/" +
      encodeURIComponent(teacher.challengeId)
    : "/student/submissions";
  const response = await axios.get(API_HOST + "/" + API_VERSION + path, {
    params: { classroomId },
    headers: await TokenHandler.getHeaders(),
    signal,
    timeout: 15000,
  });
  return response.data;
}
export interface StudentActivityEvent {
  id: string;
  at: string;
  action: string;
  title: string;
  challengeId: string;
  challengeTitle: string;
  source?: string;
  method?: string;
  answers?: {
    variables?: Record<string, unknown>;
    challengeVariableAnswers?: Record<string, unknown>;
    labels?: Record<string, string>;
  };
}

export interface StudentActivityPage {
  data: StudentActivityEvent[];
  hasMore: boolean;
  offset: number;
  limit: number;
}

export async function getStudentActivity(
  classroomId: string,
  studentId: string | undefined,
  offset: number,
  signal: AbortSignal,
): Promise<StudentActivityPage> {
  const path = studentId
    ? `/admin/students/${encodeURIComponent(studentId)}/activity`
    : "/student/activity";
  const response = await axios.get(`${API_HOST}/${API_VERSION}${path}`, {
    headers: await TokenHandler.getHeaders(),
    params: { classroomId, offset, limit: 10 },
    timeout: 15000,
    signal,
  });
  return response.data;
}
