import { abortable } from "../utils/requestDeadline";
import type { IOrganization } from "../types/organization";

// ClerkTokenHandler for Clerk authentication
class ClerkTokenHandler {
  private tokenGetter:
    | ((options?: { skipCache?: boolean }) => Promise<string | null>)
    | null = null;

  // ---------------------------------------------------------------------------
  // Token handling
  // ---------------------------------------------------------------------------

  // Set the token getter function (called from ClerkAuthProvider)
  setTokenGetter(
    getter: (options?: { skipCache?: boolean }) => Promise<string | null>,
  ) {
    this.tokenGetter = getter;
  }

  // Get token from Clerk
  async getToken(options?: { skipCache?: boolean }): Promise<string | null> {
    // Let network failures propagate so they are not mistaken for sign-out.
    if (this.tokenGetter) return this.tokenGetter(options);

    if (typeof window === "undefined") return null;
    const clerk = (
      window as Window & {
        Clerk?: {
          session?: {
            getToken: (options?: {
              skipCache?: boolean;
            }) => Promise<string | null>;
          };
        };
      }
    ).Clerk;
    return clerk?.session ? clerk.session.getToken(options) : null;
  }

  // ---------------------------------------------------------------------------
  // Organization helpers
  // ---------------------------------------------------------------------------

  getCurrentOrganization(): IOrganization | null {
    const item = localStorage.getItem("currentOrganization");
    if (!item || item === "undefined") return null;

    try {
      return JSON.parse(item);
    } catch {
      return null;
    }
  }

  setCurrentOrganization(organization: IOrganization) {
    localStorage.setItem("currentOrganization", JSON.stringify(organization));
  }

  removeCurrentOrganization() {
    localStorage.removeItem("currentOrganization");
  }

  // ---------------------------------------------------------------------------
  // Headers (Organization context)
  // ---------------------------------------------------------------------------

  async getHeaders(options?: {
    skipCache?: boolean;
    signal?: AbortSignal;
  }): Promise<Record<string, string>> {
    options?.signal?.throwIfAborted();
    const token = await abortable(
      this.getToken({ skipCache: options?.skipCache }),
      options?.signal,
    );
    options?.signal?.throwIfAborted();

    const currentOrganization = this.getCurrentOrganization();
    const context: Record<string, string> = {};
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location?.search);
      const path = window.location?.pathname;
      const school = window.sessionStorage?.getItem("scaleSchool");
      const room = window.sessionStorage?.getItem("scaleRoom");
      if (school && path !== "/platform" && !params.has("orgId")) {
        context["X-Platform-Organization"] = school;
        if (room) context["X-Platform-Classroom"] = room;
      }
      if (path === "/settings") {
        if (params.get("pool")) context["X-Billing-Mode"] = params.get("pool")!;
        if (school && params.get("teacher"))
          context["X-Billing-Teacher"] = params.get("teacher")!;
      }
    }

    interface OrganizationWithRole extends IOrganization {
      role?: string;
    }

    const orgWithRole = currentOrganization as OrganizationWithRole | null;

    return {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
      "ngrok-skip-browser-warning": "true",

      ...context,
      // Organization context
      ...(currentOrganization?.id && {
        "X-Organization": currentOrganization.id,
        ...(orgWithRole?.role
          ? { "X-Organization-Role": orgWithRole.role }
          : {}),
      }),
    };
  }
}

const clerkTokenHandler = new ClerkTokenHandler();
export default clerkTokenHandler;
