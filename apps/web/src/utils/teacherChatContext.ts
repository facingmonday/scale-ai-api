import type { ChatContext } from "../services/teacherChat";

const recordId = /^[a-f\d]{24}$/i;

export function contextFromPath(
  pathname: string,
  search: string,
  classroomId: string,
): ChatContext {
  const queryClassroom = new URLSearchParams(search).get("classroomId");
  if (queryClassroom && queryClassroom !== classroomId) return {};
  const [, section, id] = pathname.split("/");
  if (!id || !recordId.test(id)) return {};
  return section === "challenges"
    ? { challengeId: id }
    : section === "students"
      ? { studentId: id }
      : {};
}
