import axios from "axios";
import { API_HOST, API_VERSION } from "../config";
import { authenticatedRequest } from "./authenticatedRequest";

export type DraftContext = {
  variables: Record<string, unknown>;
  challengeVariableAnswers: Record<string, unknown>;
};
export type ChatContext = {
  challengeId?: string;
  studentId?: string;
  draft?: DraftContext;
};
export type TeacherChatRun = {
  id: string;
  clientMessageId: string;
  prompt: string;
  context: ChatContext;
  status:
    | "queued"
    | "working"
    | "cancelling"
    | "completed"
    | "failed"
    | "cancelled";
  active: boolean;
  progress: string;
  output: string;
  error: string | null;
  createdAt: string;
  completedAt?: string;
  durationMs?: number;
  toolWarnings: { tool: string; error: string }[];
};
export type RoundOption = {
  id: string;
  title: string;
  week?: number;
  resultCount: number;
};
export type StudentOption = {
  id: string;
  name: string;
  studentNumber?: string;
};
export type Page<T> = {
  data: T[];
  hasMore: boolean;
  page: number;
  total: number;
  defaultRoundId?: string;
};
export type History = {
  runs: TeacherChatRun[];
  hasMore: boolean;
  before: string | null;
};
const url = `${API_HOST}/${API_VERSION}/ai/teacher-chat`;
async function request<T>(
  classroomId: string,
  path: string,
  method = "GET",
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return authenticatedRequest(
    async (headers) =>
      (
        await axios.request<T>({
          url: `${url}${path}`,
          method,
          data,
          signal,
          headers: { ...headers, "x-classroom": classroomId },
        })
      ).data,
    signal,
  );
}
export function chatError(error: unknown): string {
  return axios.isAxiosError(error)
    ? error.response?.data?.error ||
        "Connection interrupted. Your work continues in the background."
    : error instanceof Error
      ? error.message
      : "Unable to load the assistant";
}
export const teacherChat = {
  history: (classroomId: string, before?: string, signal?: AbortSignal) =>
    request<History>(
      classroomId,
      before ? `/?before=${before}` : "/",
      "GET",
      undefined,
      signal,
    ),
  rounds: (classroomId: string, page = 1, signal?: AbortSignal) =>
    request<Page<RoundOption>>(
      classroomId,
      `/rounds?page=${page}`,
      "GET",
      undefined,
      signal,
    ),
  round: (classroomId: string, id: string, signal?: AbortSignal) =>
    request<{ round: RoundOption }>(
      classroomId,
      `/rounds/${id}`,
      "GET",
      undefined,
      signal,
    ),
  students: (
    classroomId: string,
    query = "",
    page = 1,
    studentId?: string,
    signal?: AbortSignal,
  ) =>
    request<Page<StudentOption>>(
      classroomId,
      `/students?query=${encodeURIComponent(query)}&page=${page}${studentId ? `&studentId=${studentId}` : ""}`,
      "GET",
      undefined,
      signal,
    ),
  submit: (
    classroomId: string,
    prompt: string,
    context: ChatContext,
    clientMessageId: string,
  ) =>
    request<{ run: TeacherChatRun }>(classroomId, "/messages", "POST", {
      prompt,
      context,
      clientMessageId,
    }),
  run: (classroomId: string, id: string, signal?: AbortSignal) =>
    request<{ run: TeacherChatRun }>(
      classroomId,
      `/runs/${id}`,
      "GET",
      undefined,
      signal,
    ),
  cancel: (classroomId: string, id: string) =>
    request<{ run: TeacherChatRun }>(classroomId, `/runs/${id}/cancel`, "POST"),
};
