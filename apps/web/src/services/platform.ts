import axios from "axios";
import { API_HOST, API_VERSION } from "../config";
import TokenHandler from "./base";

export interface Teacher {
  _id: string;
  name: string;
  email: string;
}
export type Funding = "shared" | "professor" | "student";
export const fundingLabels: Record<Funding, string> = {
  shared: "Shared school seats",
  professor: "Professor balances",
  student: "Student payments only",
};
export async function schoolRequest<T>(
  path: string,
  method = "GET",
  data?: unknown,
  school?: string,
  classroom?: string,
): Promise<T> {
  const headers = await TokenHandler.getHeaders();
  if (school) headers["X-Platform-Organization"] = school;
  if (classroom) headers["x-classroom"] = classroom;
  const response = await axios({
    url: API_HOST + "/" + API_VERSION + path,
    method,
    headers,
    data,
  });
  return response.data.data;
}
export function requestMessage(error: unknown) {
  return (
    (axios.isAxiosError(error) &&
      (error.response?.data?.error || error.response?.data?.message)) ||
    "Could not complete this action. Refresh and try again."
  );
}
