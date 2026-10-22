import { useAuth } from "../../context/AuthContext";
import { teacherChat } from "../../services/teacherChat";
import AssistantChatPanel from "./AssistantChatPanel";
export default function TeacherChat() {
  const { activeClassroom, userRole, organization, user } = useAuth();
  if (
    userRole !== "org:admin" ||
    activeClassroom?.role !== "admin" ||
    !user?.id ||
    !organization?.id
  )
    return null;
  return (
    <AssistantChatPanel
      key={`${organization.id}:${user.id}:${activeClassroom._id}`}
      classroomId={activeClassroom._id}
      classroomName={activeClassroom.name}
      userId={user.id}
      audience="teacher"
      api={teacherChat}
    />
  );
}
