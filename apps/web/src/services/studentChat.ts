import axios from "axios";
import { API_HOST, API_VERSION } from "../config";
import { authenticatedRequest } from "./authenticatedRequest";
import type {
  ChatContext,
  TeacherChatRun,
  RoundOption,
  StudentOption,
  Page,
  History,
} from "./teacherChat";
const url = `${API_HOST}/${API_VERSION}/ai/student-chat`;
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
export const studentChat = {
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
  students: async (): Promise<Page<StudentOption>> => ({
    data: [],
    hasMore: false,
    page: 1,
    total: 0,
  }),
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
