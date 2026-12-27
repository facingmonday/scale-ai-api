import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import {
  useAuth as useClerkAuth,
  useUser,
  useOrganization,
  useClerk,
} from "@clerk/clerk-react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import { AuthenticationRequiredError } from "../services/authenticatedRequest";
import authService from "../services/auth";
import TokenHandler from "../services/base";
import type { Classroom } from "../types/classroom";
import type { BillingSummary } from "../types/licensing";
import { CLERK_JWT_TEMPLATE } from "../config";

type ClerkOrganizationLike = {
  fundingMode?: "shared" | "student" | "professor";
  id?: string;
  name?: string | null;
};
type ClerkOrganizationMembershipLike = {
  role?: string;
  organization?: ClerkOrganizationLike;
  organizationId?: string;
};
type ClerkUserLike = {
  id?: string;
  imageUrl?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  organizationMemberships?: ClerkOrganizationMembershipLike[];
  publicMetadata?: {
    activeClassroom?: ClerkActiveClassroom;
    [k: string]: unknown;
  };
  reload?: () => Promise<unknown>;
};

export interface ClerkActiveClassroom {
  classroomId: string;
  classroomName: string;
  role: "admin" | "member";
  setAt: string;
}

type BackendRouteNode = {
  key: string;
  pageKey?: string;
  route?: string;
  collapse?: BackendRouteNode[];
  [k: string]: unknown;
};

interface AuthContextType {
  isAuthenticated: boolean;
  isLoading: boolean;
  user: ClerkUserLike | null | undefined;
  routes: BackendRouteNode[];
  organization: ClerkOrganizationLike | null | undefined;
  platformAdmin: boolean;
  platformMfaRequired: boolean;
  memberId?: string;
  userRole: string | null;
  activeClassroom: Classroom | null;
  setNewActiveClassroom: (classroom: Classroom) => Promise<void>;
  clearActiveClassroom: () => Promise<void>;
  logout: () => Promise<void>;
  refetchMe: (
    signal?: AbortSignal,
  ) => Promise<
    | { activeClassroom: Classroom | null; routes: BackendRouteNode[] }
    | undefined
  >;
  switchOrganization: (organizationId: string) => Promise<void>;
  hasAccess: boolean;
  authError: string | null;
  billing: BillingSummary | null;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { isSignedIn, getToken } = useClerkAuth();
  const { user } = useUser();
  const { organization: clerkOrganization } = useOrganization();
  const clerk = useClerk();
  const navigate = useNavigate();
  const [routes, setRoutes] = useState<BackendRouteNode[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [activeClassroom, setActiveClassroom] = useState<Classroom | null>(
    null,
  );
  const [billing, setBilling] = useState<BillingSummary | null>(null);

  const [organization, setOrganization] =
    useState<ClerkOrganizationLike | null>(null);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [memberId, setMemberId] = useState<string>();
  const [platformAdmin, setPlatformAdmin] = useState(false);
  const [platformMfaRequired, setPlatformMfaRequired] = useState(false);

  // Token bridge (replaces ClerkAuthProvider)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    TokenHandler.setTokenGetter((options) =>
      getToken({
        ...options,
        ...(CLERK_JWT_TEMPLATE ? { template: CLERK_JWT_TEMPLATE } : {}),
      }),
    );
  }, [getToken]);

  // ---------------------------------------------------------------------------
  // Fetch /auth/me
  // ---------------------------------------------------------------------------
  const fetchMe = useCallback(
    async (opts?: {
      silent?: boolean;
      signal?: AbortSignal;
    }): Promise<
      | { activeClassroom: Classroom | null; routes: BackendRouteNode[] }
      | undefined
    > => {
      if (!isSignedIn) return undefined;
      opts?.signal?.throwIfAborted();

      const silent = opts?.silent ?? true;
      if (!silent) {
        setIsLoading(true);
      }
      setAuthError(null);
      try {
        const data = await authService.getMe(opts?.signal);
        opts?.signal?.throwIfAborted();
        const classroom = data?.activeClassroom || null;
        const routesData = data?.routes || [];
        setOrganization(data?.organization || null);
        setUserRole(data?.userRole || null);
        setMemberId(data?.user?._id);
        setPlatformAdmin(!!data?.platformAdmin);
        setPlatformMfaRequired(!!data?.platformMfaRequired);
        setRoutes(routesData);
        setActiveClassroom(classroom);
        setBilling(data?.billing || null);
        return { activeClassroom: classroom, routes: routesData };
      } catch (err) {
        opts?.signal?.throwIfAborted();
        console.error("Failed to fetch auth context:", err);
        if (err instanceof AuthenticationRequiredError) {
          setAuthError("Your session has expired. Please sign in again.");
          window.sessionStorage?.removeItem("scaleSchool");
          window.sessionStorage?.removeItem("scaleRoom");
          await clerk.signOut();
          return undefined;
        }

        if (
          axios.isAxiosError(err) &&
          err.response?.data?.code === "TEACHER_INVITE_REQUIRED"
        ) {
          setRoutes([]);
          setBilling(null);
          setActiveClassroom(null);
          setAuthError(
            "Teacher access requires a SCALE invitation for this organization. Open your invitation email or contact SCALE.",
          );
          return undefined;
        }
        setAuthError("Failed to load auth context. Please try again.");
        return undefined;
      } finally {
        if (!opts?.signal?.aborted) setIsLoading(false);
      }
    },
    [clerk, isSignedIn],
  );

  useEffect(() => {
    if (!isSignedIn) return;
    const controller = new AbortController();
    // Clerk can replace its session while an organization switch is settling.
    const start = window.setTimeout(() => {
      void fetchMe({ silent: false, signal: controller.signal }).catch(
        (err) => {
          if (!controller.signal.aborted) console.error(err);
        },
      );
    }, 0);
    return () => {
      window.clearTimeout(start);
      controller.abort();
    };
  }, [isSignedIn, clerkOrganization?.id, fetchMe]);

  // ---------------------------------------------------------------------------
  // Classroom setters
  // ---------------------------------------------------------------------------
  const setNewActiveClassroom = async (classroom: Classroom) => {
    try {
      // Call backend API to update user metadata
      await authService.setActiveClassroom(classroom._id);

      // Force Clerk to refresh user data
      await user?.reload();

      // Refetch routes since backend returns different routes with active classroom
      await fetchMe();

      // Navigate to dashboard now that routes include it
      navigate("/", { replace: true });
    } catch (error) {
      console.error("Failed to set active classroom:", error);
      throw error;
    }
  };

  const clearActiveClassroom = async () => {
    try {
      // Call backend API to clear (send null)
      await authService.setActiveClassroom(null);

      // Force Clerk to refresh user data
      await user?.reload();

      // Refetch routes to get classroom-less routes
      await fetchMe();

      const targetPath = "/";
      navigate(targetPath, { replace: true });
    } catch (error) {
      console.error("Failed to clear active classroom:", error);
      throw error;
    }
  };

  // ---------------------------------------------------------------------------
  // Logout
  // ---------------------------------------------------------------------------
  const logout = async () => {
    try {
      setRoutes([]);
      setActiveClassroom(null);
      window.sessionStorage?.removeItem("scaleSchool");
      window.sessionStorage?.removeItem("scaleRoom");
      await clerk.signOut();
      navigate("/auth", { replace: true });
    } catch (err) {
      console.error("Logout failed:", err);
    }
  };

  // ---------------------------------------------------------------------------
  const switchOrganization = async (organizationId: string) => {
    if (!clerk) return;

    try {
      window.sessionStorage?.removeItem("scaleSchool");
      window.sessionStorage?.removeItem("scaleRoom");
      await clerk.setActive({ organization: organizationId });
      setRoutes([]); // Reset route fetch status to trigger a refetch
      // The organization change will be detected by the useEffect and trigger a page refresh
      await fetchMe();
    } catch (error) {
      console.error("Failed to switch organization:", error);
      throw error;
    }
  };

  // ---------------------------------------------------------------------------
  const hasAccess = true;

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated: !!isSignedIn,
        isLoading,
        user,
        routes,
        organization,
        userRole,
        memberId,
        platformAdmin,
        platformMfaRequired,
        activeClassroom,
        switchOrganization,
        setNewActiveClassroom,
        clearActiveClassroom,
        logout,
        refetchMe: (signal) => fetchMe({ silent: true, signal }),
        hasAccess,
        authError,
        billing,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = (): AuthContextType => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
};
