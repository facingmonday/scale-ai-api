import { useAuth } from "../../context/AuthContext";
import { studentChat } from "../../services/studentChat";
import AssistantChatPanel from "./AssistantChatPanel";

export default function StudentChat() {
  const { activeClassroom, organization, user } = useAuth();
  if (
    activeClassroom?.lifecycle?.status === "closed" ||
    activeClassroom?.role !== "member" ||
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
      audience="student"
      api={studentChat}
    />
  );
}
