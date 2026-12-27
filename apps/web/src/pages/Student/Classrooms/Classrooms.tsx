import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../../context/AuthContext";

import ClassroomCard from "../../../components/ClassroomCard";
import type { ClassroomWithVirtuals } from "../../../types/classroom";
import BasicLayout from "../../../components/Layouts/BasicLayout";
import enrollmentService from "../../../services/enrollment";
import LoadingOverlay from "../../../components/LoadingOverlay";
const Classrooms = () => {
  const { setNewActiveClassroom, activeClassroom, isLoading } = useAuth();
  const navigate = useNavigate();

  const [classrooms, setClassrooms] = useState<ClassroomWithVirtuals[]>([]);
  const [isFetchingClassrooms, setIsFetchingClassrooms] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [joiningClassroomId, setJoiningClassroomId] = useState<string | null>(
    null,
  );
  // Redirect if user already has an active classroom
  useEffect(() => {
    if (!isLoading && activeClassroom) {
      navigate("/", { replace: true });
    }
  }, [activeClassroom, isLoading, navigate]);

  const fetchClassrooms = async () => {
    setIsFetchingClassrooms(true);
    setError(null);
    try {
      // Fetch user's enrolled classrooms
      const myClassesData = await enrollmentService.getMyClasses();
      const enrolledClassrooms = myClassesData.data;
      setClassrooms(enrolledClassrooms);
    } catch (err) {
      console.error("Failed to fetch classrooms:", err);
      const errorMessage =
        err && typeof err === "object" && "response" in err
          ? (err as { response?: { data?: { message?: string } } }).response
              ?.data?.message
          : undefined;
      setError(errorMessage || "Failed to load classrooms");
    } finally {
      setIsFetchingClassrooms(false);
    }
  };

  useEffect(() => {
    if(isLoading || activeClassroom) return;
    const start=window.setTimeout(fetchClassrooms,0);
    return ()=>window.clearTimeout(start);
  },[isLoading,activeClassroom]);

  const enter = async (room: ClassroomWithVirtuals) => {
    setJoiningClassroomId(room._id);
    try {
      await setNewActiveClassroom(room);
    } catch {
      setError("Unable to open class. Refresh to check your enrollment.");
    } finally {
      setJoiningClassroomId(null);
    }
  };

  if (error && classrooms.length === 0) {
    return (
      <div className="page">
        <div className="container">
          <div className="card text-center">
            <p className="text-text-muted mb-4">{error}</p>
            <button onClick={fetchClassrooms} className="btn-teal">
              Try Again
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <BasicLayout>
      <LoadingOverlay loading={isFetchingClassrooms} />
      <div className="page">
        <div className="container">
          {/* Header */}
          <div className="flex items-center justify-between mb-6">
            <h1 className="heading-xl">My Classes ({classrooms.length})</h1>
          </div>

          {error && <p role="alert">{error}</p>}
          <div className="classroom-card-grid">
            {classrooms.map((room) => (
              <ClassroomCard
                key={room._id}
                classroom={room}
                showJoinButton
                isEnrolled
                onJoinClick={() => enter(room)}
                isJoining={joiningClassroomId === room._id}
              />
            ))}
          </div>
          {!isFetchingClassrooms && !classrooms.length && (
            <p>Open your professor’s classroom link to enroll.</p>
          )}
        </div>
      </div>
    </BasicLayout>
  );
};

export default Classrooms;
