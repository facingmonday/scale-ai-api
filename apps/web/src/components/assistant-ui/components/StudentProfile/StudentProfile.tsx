import React from "react";
import { AlertTriangle } from "lucide-react";

export const StudentProfile: React.FC<{ success: boolean; profile?: any; error?: string }> = ({
  success,
  profile,
  error
}) => {
  if (!success || error || !profile) {
    return (
      <div className="p-4 rounded-xl border border-destructive/20 bg-destructive/10 text-destructive text-sm flex items-center gap-2">
        <AlertTriangle className="size-4 shrink-0" />
        <span>Failed to load profile: {error || "Unknown error"}</span>
      </div>
    );
  }

  return <section className="rounded-xl border p-4">
    {profile.imageUrl && <img className="size-12 rounded-lg" src={profile.imageUrl} alt="" />}
    <h3 className="font-semibold">{profile.shopName}</h3>
    <p>{profile.storeDescription}</p>
  </section>;
};
