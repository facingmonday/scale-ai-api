import React, { useEffect, useState, type ReactNode } from "react";
import { isAxiosError } from "axios";
import profileService from "../services/profile";
import type { Profile } from "../types/profile";
import { formatProfileType, unwrap } from "./dashboard/utils";
import LoadingOverlay from "./LoadingOverlay";

interface StudentProfileViewProps {
  studentId: string;
  classroomId: string;
  classroomName?: string;
  currentLedger?: ReactNode;
}

const StudentProfileView: React.FC<StudentProfileViewProps> = ({
  studentId,
  classroomId,
  classroomName,
  currentLedger,
}) => {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!classroomId || !studentId) {
      return;
    }

    const controller = new AbortController();
    const fetchData = async () => {
      setIsLoading(true);
      setError(false);
      try {
        const profileRes = await profileService.getStudentStoreAdmin(
          classroomId,
          studentId,
          controller.signal,
        );
        if (!controller.signal.aborted) setProfile(unwrap(profileRes) as Profile);
      } catch (err) {
        if (!controller.signal.aborted) {
          if (isAxiosError(err) && err.response?.status === 404) setProfile(null);
          else { console.error("Failed to fetch student profile:", err); setError(true); }
        }
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    };

    void fetchData();
    return () => controller.abort();
  }, [classroomId, studentId, retry]);

  if (isLoading && !profile) return <div className="card"><p role="status">Loading store profile…</p>{currentLedger}</div>;
  if (error) return <div className="card"><p role="alert">Store profile is temporarily unavailable.</p><button type="button" className="btn-outline mt-3" onClick={() => setRetry((value) => value + 1)}>Retry profile</button>{currentLedger}</div>;

  if (!profile) {
    return (
      <div className="card text-center py-8">
        <h2 className="heading-lg mb-2">No Profile Found</h2>
        <p className="text-text-muted mb-4">
          This student hasn't created a profile yet.
        </p>
        {currentLedger}
      </div>
    );
  }

  return (
    <div className="card">
      <LoadingOverlay loading={isLoading} />
      <div className="flex flex-col sm:flex-row gap-5">
      <div className="w-32 sm:w-1/5 shrink-0">
        {profile.imageUrl ? (
          <img
            src={profile.imageUrl}
            alt={profile.shopName}
            className="w-full aspect-square object-cover rounded-lg"
            loading="lazy"
          />
        ) : (
          <div className="w-full aspect-square rounded-lg border border-ui-border bg-ui-muted flex items-center justify-center">
            <i className="pi pi-user text-4xl text-text-muted" aria-hidden />
            <span className="sr-only">No profile image</span>
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="min-w-0">
          <div className="text-sm text-text-muted">
            {classroomName}
            {profile.profileType ? " • " + formatProfileType(profile.profileType) : ""}
          </div>
          <h2 className="text-xl md:text-3xl font-semibold truncate mt-2">
            {profile.shopName?.trim() || "Student's profile"}
          </h2>
          {profile.studentId && (
            <div className="text-sm text-text-muted mt-1">
              Student ID:{" "}
              <span className="text-text-primary">{profile.studentId}</span>
            </div>
          )}

          <dl className="mt-4 grid gap-4 border-t border-ui-border pt-4 sm:grid-cols-2">
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                Location
              </dt>
              <dd className="mt-1 break-words text-text-primary">
                {profile.storeLocation?.trim() || "Not provided"}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                Description
              </dt>
              <dd className="mt-1 whitespace-pre-wrap break-words text-text-primary">
                {profile.storeDescription?.trim() || "Not provided"}
              </dd>
            </div>
          </dl>
        </div>

      </div>
      </div>
      {currentLedger}
    </div>
  );
};

export default StudentProfileView;
