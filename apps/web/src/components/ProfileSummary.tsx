import React from "react";
import type { Profile } from "@/types/profile";

type Props = {
  profile: Profile | null;
};

const StoreSummary: React.FC<Props> = ({ profile }) => {
  if (!profile) {
    return null;
  }

  return (
    <div className="card">
      <div className="flex items-start gap-4 mb-4">
        {profile.imageUrl && (
          <div className="flex-shrink-0 w-16 h-16 rounded-lg overflow-hidden border border-ui-border bg-ui-muted">
            <img
              src={profile.imageUrl}
              alt={profile.shopName || "Profile"}
              className="w-full h-full object-cover"
            />
          </div>
        )}
        <div className="flex-1 min-w-0">
          {profile.shopName && (
            <h3 className="heading-md mb-1">{profile.shopName}</h3>
          )}
          <p className="text-sm text-text-muted">{profile.storeDescription}</p>
        </div>
      </div>
    </div>
  );
};
export default StoreSummary;
