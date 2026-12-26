import TokenHandler from "./base";
import { API_HOST, API_VERSION } from "../config";
import axios from "axios";
import { authenticatedRequest } from "./authenticatedRequest";
import { withRequestDeadline } from "../utils/requestDeadline";
import type {
  AdminDashboardResponse,
  StudentDashboardResponse,
} from "../types/dashboard";
import type { BillingMode, JoinPolicy } from "../types/licensing";
import type { ClassroomAutomationSettings } from "../types/classroom";
import type { ClassroomAttention } from "../types/classroomAttention";
import type { CalendarReminder } from "../utils/challengeCalendar";
import type {
  ClassroomReadiness,
  ReadinessOperation,
} from "../types/readiness";

async function create(data: {
  enrollmentDays?: number;
  name: string;
  description?: string;
  imageUrl?: string;
  templateId?: string;
  billingMode?: BillingMode;
  joinPolicy?: JoinPolicy;
  studentPaysAllowed?: boolean;
  allowedDomains?: string[];
  accessCode?: string;
  allowAnonymousJoin?: boolean;
}) {
  const response = await axios.post(
    `${API_HOST}/${API_VERSION}/admin/class`,
    data,
    {
      headers: await TokenHandler.getHeaders(),
    },
  );
  return response.data;
}

async function getAdminDashboard(
  classroomId: string,
  signal?: AbortSignal,
): Promise<AdminDashboardResponse> {
  const response = await withRequestDeadline(
    (requestSignal) => authenticatedRequest((headers) =>
      axios.get<AdminDashboardResponse>(
        `${API_HOST}/${API_VERSION}/admin/class/${classroomId}/dashboard`,
        { headers, signal: requestSignal },
      ), requestSignal),
    signal,
  );
  return response.data;
}

async function getStudentDashboard(
  classroomId: string,
  signal?: AbortSignal,
): Promise<StudentDashboardResponse> {
  const response = await withRequestDeadline(
    (requestSignal) => authenticatedRequest((headers) =>
      axios.get<{ success: boolean; data: StudentDashboardResponse }>(
        `${API_HOST}/${API_VERSION}/student/class/${classroomId}/dashboard`,
        { headers, signal: requestSignal },
      ), requestSignal),
    signal,
  );
  return response.data.data;
}

async function getAttention(classroomId: string, signal?: AbortSignal): Promise<ClassroomAttention> {
  const response = await axios.get<ClassroomAttention>(
    `${API_HOST}/${API_VERSION}/admin/class/${classroomId}/attention`,
    { headers: await TokenHandler.getHeaders(), signal },
  );
  return response.data;
}

async function getCalendarReminders(classroomId: string, signal?: AbortSignal): Promise<CalendarReminder[]> {
  const response = await axios.get<{ reminders: CalendarReminder[] }>(
    `${API_HOST}/${API_VERSION}/admin/class/${classroomId}/calendar-reminders`,
    { headers: await TokenHandler.getHeaders(), signal },
  );
  return response.data.reminders;
}

async function getPreflight(
  classroomId: string,
  options: {
    challengeId?: string | null;
    operation?: ReadinessOperation;
  } = {},
): Promise<ClassroomReadiness> {
  const response = await axios.get<ClassroomReadiness>(
    `${API_HOST}/${API_VERSION}/admin/classrooms/${classroomId}/preflight`,
    {
      headers: await TokenHandler.getHeaders(),
      params: {
        ...(options.challengeId ? { challengeId: options.challengeId } : {}),
        operation: options.operation || "process",
      },
    },
  );
  return response.data;
}

async function inviteStudent(classroomId: string, email: string) {
  const response = await axios.post(
    `${API_HOST}/${API_VERSION}/admin/class/${classroomId}/invite`,
    { email },
    {
      headers: await TokenHandler.getHeaders(),
    },
  );
  return response.data;
}

async function getAll() {
  const response = await axios.get(`${API_HOST}/${API_VERSION}/admin/class`, {
    headers: await TokenHandler.getHeaders(),
  });
  return response.data;
}

async function update(
  classroomId: string,
  data: Partial<{
    name: string;
    description: string;
    imageUrl: string;
    prompts: Array<{
      role: "system" | "user" | "assistant" | "developer";
      content: string;
    }>;
    billingMode: BillingMode;
    joinPolicy: JoinPolicy;
    studentPaysAllowed: boolean;
    allowedDomains: string[];
    accessCode: string;
    allowAnonymousJoin: boolean;
    automationSettings: ClassroomAutomationSettings;
    gradingSettings: { defaultChallengePoints: number };
  }>,
) {
  const response = await axios.put(
    `${API_HOST}/${API_VERSION}/admin/class/${classroomId}`,
    data,
    {
      headers: await TokenHandler.getHeaders(),
    },
  );
  return response.data;
}

async function remove(classroomId: string) {
  const response = await axios.delete(
    `${API_HOST}/${API_VERSION}/admin/class/${classroomId}`,
    {
      headers: await TokenHandler.getHeaders(),
    },
  );
  return response.data;
}

async function removeAllVariables(classroomId: string) {
  const response = await axios.delete(
    `${API_HOST}/${API_VERSION}/admin/class/${classroomId}/variables`,
    {
      headers: await TokenHandler.getHeaders(),
    },
  );
  return response.data;
}

async function restoreTemplate(
  classroomId: string,
  body?: { templateId?: string; templateKey?: string },
) {
  const response = await axios.post(
    `${API_HOST}/${API_VERSION}/admin/class/${classroomId}/restore-template`,
    body ?? {},
    {
      headers: await TokenHandler.getHeaders(),
    },
  );
  return response.data;
}

export type LifecycleChange = {
  action: "schedule" | "close" | "cancel" | "reopen" | "access" | "enrollment";
  revision: number;
  date?: string;
  time?: string;
  access?: "read_only" | "none";
  enrollmentDays?: number;
  confirm?: boolean;
};

async function lifecycle(id: string, change?: LifecycleChange) {
  const response = await authenticatedRequest((headers) =>
    axios.request<{ data: import("../types/classroom").ClassroomLifecycle }>({
      url: `${API_HOST}/${API_VERSION}/admin/class/${id}/lifecycle`,
      method: change ? "PUT" : "GET",
      headers,
      data: change,
    }),
  );
  return response.data.data;
}

const classroomService = {
  lifecycle,
  async semester(classroomId: string, copied = false, signal?: AbortSignal) {
    const res = await axios({
      url: `${API_HOST}/${API_VERSION}/admin/class/${classroomId}/semester-setup`,
      method: copied ? "POST" : "GET",
      headers: await TokenHandler.getHeaders(),
      signal,
    });
    return res.data;
  },
  create,
  getAdminDashboard,
  getAttention,
  getCalendarReminders,
  getStudentDashboard,
  getPreflight,
  inviteStudent,
  getAll,
  update,
  remove,
  removeAllVariables,
  restoreTemplate,
};

export default classroomService;
