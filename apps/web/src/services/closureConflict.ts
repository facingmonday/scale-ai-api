import axios, { type AxiosError, type AxiosResponse } from "axios";

// Retry only a rejected schedule proposal. Never replay an ambiguous write.
export async function confirmSchedule(
  error: AxiosError<{
    code?: string;
    error?: string;
    details?: { cutoff?: string };
  }>,
): Promise<AxiosResponse> {
  const data = error.response?.data;
  if (
    error.response?.status !== 409 ||
    data?.code !== "SCHEDULE_CONFLICT" ||
    !data.details?.cutoff ||
    !error.config
  )
    throw error;
  if (!window.confirm(data.error + "\n\nKeep this schedule anyway?"))
    throw error;
  const body =
    typeof error.config.data === "string"
      ? JSON.parse(error.config.data)
      : error.config.data;
  return axios.request({
    ...error.config,
    data: { ...body, confirmClosureAt: data.details.cutoff },
  });
}
