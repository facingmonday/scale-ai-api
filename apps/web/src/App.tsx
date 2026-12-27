import { Suspense } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  ClerkLoaded,
  ClerkLoading,
  SignedIn,
  SignedOut,
} from "@clerk/clerk-react";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";

import * as Pages from "./pages";
import { JoinOrganization } from "./pages/JoinOrganization";
import ClassroomLinkLanding from "./pages/Classrooms/ClassroomLinkLanding";
import AuthPage from "./pages/Auth/Auth";
import ClassroomCreate from "./pages/Teacher/ClassroomCreate/ClassroomCreate";

import { AuthProvider, useAuth } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { GlobalContextProvider } from "./context/GlobalContext";
import TeacherClassroom from "./pages/Teacher/Classroom";
import LoadingOverlay from "./components/LoadingOverlay";
import ScrollToTop from "./components/ScrollToTop";
import HelpScoutBeacon from "./components/HelpScoutBeacon";
import TeacherChat from "./components/AIComponents/TeacherChat";
import StudentChat from "./components/AIComponents/StudentChat";

const LoadingScreen = () => <LoadingOverlay loading={true} />;

const AuthErrorScreen = ({
  message,
  onRetry,
  onSignOut,
}: {
  message: string;
  onRetry: () => void;
  onSignOut: () => void;
}) => (
  <div className="page">
    <div className="container">
      <div className="card text-center py-12">
        <h2 className="heading-lg mb-2">Authentication issue</h2>
        <p className="text-text-muted mb-6">{message}</p>
        <div className="flex items-center justify-center gap-3">
          <button className="btn-teal" onClick={onRetry}>
            Try Again
          </button>
          <button className="btn-outline" onClick={onSignOut}>
            Sign Out
          </button>
        </div>
      </div>
    </div>
  </div>
);

const TeacherOnly = ({ children }: { children: React.ReactNode }) => {
  const { isLoading, userRole, routes, authError } = useAuth();
  if (isLoading || (userRole === "org:admin" && !routes.length && !authError)) return <LoadingScreen />;
  if(window.sessionStorage?.getItem("scaleSchool") && window.location.pathname==="/classrooms/new")
    return <Navigate to={"/platform?school="+sessionStorage.getItem("scaleSchool")} replace/>;
  if (userRole !== "org:admin" || authError)
    return <Navigate to="/" replace />;
  return children;
};

import Platform, { SupportBanner } from "./pages/Platform";

const WorkspaceGuard = () => {
  const {
    isLoading,
    routes,
    user,
    organization,
    authError,platformAdmin,platformMfaRequired,
    refetchMe,
    logout,
  } = useAuth();

  // 1. Hard stop while anything auth-related is still loading
  if (isLoading || !user) {
    return <LoadingOverlay loading={isLoading} />;
  }

  if (!organization && !authError) {
    return <Navigate to={platformAdmin || platformMfaRequired ? "/platform" : "/join-organization"} replace />;
  }

  // 5. Routes not ready yet
  if (!routes || routes.length === 0) {
    if (authError) {
      return (
        <AuthErrorScreen
          message={authError}
          onRetry={() => void refetchMe()}
          onSignOut={() => void logout()}
        />
      );
    }
    return <LoadingOverlay loading={isLoading} />;
  }

  return <DynamicRoutes />;
};

const RootEntry = () => {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const hasJoinParams = !!params.get("orgId") && !!params.get("classroomId");

  if (hasJoinParams) {
    return <AuthPage />;
  }

  return <WorkspaceGuard />;
};

const JoinPathRedirect = () => {
  const location = useLocation();
  return <Navigate to={`/${location.search}`} replace />;
};

const DynamicRoutes = () => {
  const { routes, isLoading, userRole, authError, refetchMe, logout } =
    useAuth();
  if (isLoading) return <LoadingOverlay loading={isLoading} />;

  if ((!routes || routes.length === 0) && authError) {
    return (
      <AuthErrorScreen
        message={authError}
        onRetry={() => void refetchMe()}
        onSignOut={() => void logout()}
      />
    );
  }

  // Resolve the workspace granted by SCALE
  const appRole = userRole === "org:admin" ? "teacher" : "student";

  type RouteNode = {
    key: string;
    pageKey?: string;
    route?: string;
    collapse?: RouteNode[];
  };

  type FlattenedRoute = {
    path: string;
    pageKey?: string;
    key: string;
  };

  const flattenRoutes = (items: RouteNode[]): FlattenedRoute[] =>
    items.flatMap((r: RouteNode) => [
      ...(r.route ? [{ path: r.route, pageKey: r.pageKey, key: r.key }] : []),
      ...(r.collapse ? flattenRoutes(r.collapse) : []),
    ]);

  const flatRoutes = flattenRoutes(routes);
  return (
    <Routes>
      {flatRoutes.map((route) => {
        const rolePages =
          Pages.rolePages[appRole as keyof typeof Pages.rolePages];
        const PageComponent =
          rolePages?.[route.pageKey as keyof typeof rolePages];

        if (!PageComponent) {
          console.error(
            `Missing pageKey "${route.pageKey}" for role "${appRole}" (userRole: "${userRole}")`
          );
          return null;
        }

        return (
          <Route
            key={route.key}
            path={route.path}
            element={
              <Suspense fallback={<LoadingOverlay loading={true} />}>
                <PageComponent />
              </Suspense>
            }
          />
        );
      })}

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
};

export default function App() {
  return (
    <TooltipProvider>
      <GlobalContextProvider>
        <ThemeProvider>
          <ScrollToTop />
          <HelpScoutBeacon />
          <div className="h-screen w-full">
            <ClerkLoading>
              <LoadingOverlay loading={true} />
            </ClerkLoading>

            <ClerkLoaded>
              <SignedOut>
                <Routes>
                  <Route path="/join" element={<JoinPathRedirect />} />
                  <Route path="*" element={<AuthPage />} />
                </Routes>
              </SignedOut>

              <SignedIn>
                <AuthProvider>
                  <SupportBanner />
                  <TeacherChat />
                  <StudentChat />
                  <Routes>
                    <Route path="/platform" element={<Platform />} />
                    <Route path="/join" element={<JoinPathRedirect />} />
                    <Route
                      path="/classrooms/new"
                      element={
                        <Suspense fallback={<LoadingScreen />}>
                          <TeacherOnly><ClassroomCreate /></TeacherOnly>
                        </Suspense>
                      }
                    />
                    <Route
                      path="/classrooms/:id"
                      element={
                        <Suspense fallback={<LoadingScreen />}>
                          <ClassroomLinkLanding />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/join-organization"
                      element={
                        <Suspense fallback={<LoadingOverlay loading={true} />}>
                          <JoinOrganization />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/classroom/:id"
                      element={
                        <Suspense fallback={<LoadingOverlay loading={true} />}>
                          <TeacherOnly><TeacherClassroom /></TeacherOnly>
                        </Suspense>
                      }
                    />
                    <Route path="/*" element={<RootEntry />} />
                  </Routes>
                </AuthProvider>
              </SignedIn>
            </ClerkLoaded>
          </div>
        </ThemeProvider>
      </GlobalContextProvider>
    </TooltipProvider>
  );
}
