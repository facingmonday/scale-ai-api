import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Dialog } from "primereact/dialog";
import {
  UserProfile,

} from "@clerk/clerk-react";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import ClassroomSwitcher from "@/components/ClassroomSwitcher";

export default function Header() {
  const [openUserMenu, setOpenUserMenu] = useState(false);
  const [openMobileMenu, setOpenMobileMenu] = useState(false);
  const [showProfileDialog, setShowProfileDialog] = useState(false);
  const {
    user,
    logout,
    organization,
    activeClassroom,
    userRole,
    routes,
    platformAdmin, platformMfaRequired,
  } = useAuth();

  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();

  // Refs for menu containers
  const userMenuRef = useRef<HTMLDivElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);

  // Close menus when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        userMenuRef.current &&
        !userMenuRef.current.contains(event.target as Node)
      ) {
        setOpenUserMenu(false);
      }
      if (
        mobileMenuRef.current &&
        !mobileMenuRef.current.contains(event.target as Node)
      ) {
        setOpenMobileMenu(false);
      }
    };

    if (openUserMenu || openMobileMenu) {
      document.addEventListener("mousedown", handleClickOutside);
    }

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [openUserMenu, openMobileMenu]);

  return (
    <header className="fixed top-0 left-0 right-0 z-50 bg-brand-blue border-b border-ui-border">
      <div className="container mx-auto px-4 py-1">
        {/* First Row - Logo and Hamburger (Mobile) / Logo, Classroom Switcher, User Menu (Desktop) */}
        <div className="flex items-center justify-between h-16 gap-4">
          {/* LEFT — Logo */}
          <Link to="/" className="flex items-center gap-2 flex-shrink-0">
            <span className="text-white text-2xl font-bold">SCALE</span>
          </Link>

          {/* CENTER — Classroom Switcher (Desktop only) */}
          <div className="hidden md:flex flex-1 justify-center">
            <ClassroomSwitcher />
          </div>

          {/* RIGHT — Hamburger (Mobile) / Theme Toggle & User Profile (Desktop) */}
          <div className="flex items-center gap-3 flex-shrink-0">
            {/* Hamburger Menu (Mobile only) */}
            <div className="relative md:hidden" ref={mobileMenuRef}>
              <button
                onClick={() => setOpenMobileMenu(!openMobileMenu)}
                className="p-2 rounded-md hover:bg-white/10 transition text-white"
                aria-label="Toggle menu"
              >
                <i className="pi pi-bars text-xl" />
              </button>

              {/* Mobile Menu Dropdown */}
              {openMobileMenu && (
                <div className="absolute right-0 mt-2 w-64 rounded-lg bg-ui-surface border border-ui-border shadow-md overflow-hidden z-50">
                  {activeClassroom && (
                    <>
                      <button
                        className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                        onClick={() => {
                          navigate("/challenges");
                          setOpenMobileMenu(false);
                        }}
                      >
                        Challenges
                      </button>

                      <button
                        className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                        onClick={() => {
                          navigate("/vault");
                          setOpenMobileMenu(false);
                        }}
                      >
                        {userRole === "org:admin" ? "Classroom Vault" : "File Vault"}
                      </button>

                      {userRole === "org:admin" && (
                        <button
                          className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                          onClick={() => {
                            navigate("/students");
                            setOpenMobileMenu(false);
                          }}
                        >
                          Students
                        </button>
                      )}
                      {routes.some((route) => route.key === "completion") && userRole === "org:admin" && (
                        <button
                          type="button"
                          className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                          onClick={() => {
                            navigate("/completion");
                            setOpenMobileMenu(false);
                          }}
                        >
                          Challenge completion
                        </button>
                      )}
                      {routes.some((route) => route.key === "gradebook") && userRole === "org:admin" && (
                        <button
                          type="button"
                          className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                          onClick={() => {
                            navigate("/gradebook");
                            setOpenMobileMenu(false);
                          }}
                        >
                          Gradebook
                        </button>
                      )}
                      {userRole === "org:member" && (
                        <button
                          className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                          onClick={() => {
                            navigate("/profile");
                            setOpenMobileMenu(false);
                          }}
                        >
                          Store Profile
                        </button>
                      )}

                      {userRole === "org:member" && (
                        <button
                          className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                          onClick={() => {
                            navigate("/settings");
                            setOpenMobileMenu(false);
                          }}
                        >
                          Settings
                        </button>
                      )}
                    </>
                  )}
                  {userRole === "org:admin" && (
                    <button
                      className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                      onClick={() => {
                        navigate("/settings");
                        setOpenMobileMenu(false);
                      }}
                    >
                      Billing & Seats
                    </button>
                  )}
                  <button
                    className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                    onClick={() => {
                      setShowProfileDialog(true);
                      setOpenMobileMenu(false);
                    }}
                  >
                    Profile
                  </button>

                  <a className="block px-4 py-2 text-sm hover:bg-ui-muted" href="/join-organization">My schools</a>
                  {(platformAdmin || platformMfaRequired) && <a className="block px-4 py-2 text-sm hover:bg-ui-muted" href="/platform">Platform administration</a>}
                  <div className="border-t border-ui-border my-1" />
                  <button
                    className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                    onClick={toggleTheme}
                  >
                    {theme === "dark" ? "Light Mode" : "Dark Mode"}
                  </button>
                  <button
                    className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-ui-muted"
                    onClick={() => {
                      setOpenMobileMenu(false);
                      logout();
                    }}
                  >
                    Logout
                  </button>
                </div>
              )}
            </div>

            {/* Theme Toggle (Desktop only) */}
            <button
              onClick={toggleTheme}
              className="hidden md:flex p-2 rounded-md hover:bg-white/10 transition text-white"
              aria-label="Toggle theme"
              title={
                theme === "dark"
                  ? "Switch to light mode"
                  : "Switch to dark mode"
              }
            >
              {theme === "dark" ? (
                <i className="pi pi-sun text-xl" />
              ) : (
                <i className="pi pi-moon text-xl" />
              )}
            </button>

            {/* User Profile (Desktop only) */}
            <div className="relative hidden md:block" ref={userMenuRef}>
              <button
                onClick={() => setOpenUserMenu(!openUserMenu)}
                className="flex items-center gap-3 p-2 rounded-md hover:bg-white/10 transition"
              >
                {/* Avatar */}
                {user?.imageUrl ? (
                  <img
                    src={user.imageUrl}
                    alt="avatar"
                    className="w-8 h-8 rounded-full object-cover"
                  />
                ) : (
                  <span className="flex items-center justify-center w-8 h-8 rounded-full bg-ui-muted text-text-secondary">
                    <svg
                      className="w-8 h-8"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="2"
                        d="M16 7a4 4 0 11-8 0 4 4 0 018 0zm-4 7a7 7 0 00-7 7h14a7 7 0 00-7-7z"
                      />
                    </svg>
                  </span>
                )}

                {/* Name */}
                <div className="flex flex-col items-start justify-start">
                  <span className="font-medium text-sm text-white overflow-hidden text-ellipsis whitespace-nowrap">
                    {user?.firstName} {user?.lastName}
                  </span>
                  <span className="text-xs text-white overflow-hidden text-ellipsis whitespace-nowrap">
                    {organization?.name}
                  </span>
                </div>

                {/* Caret */}
                <svg
                  className={`w-4 h-4 text-text-secondary transition-transform ${openUserMenu ? "rotate-180" : ""
                    }`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M19 9l-7 7-7-7"
                  />
                </svg>
              </button>

              {/* Dropdown */}
              {openUserMenu && (
                <div className="absolute right-0 mt-2 w-48 rounded-lg bg-ui-surface border border-ui-border shadow-md overflow-hidden">
                  {activeClassroom && (
                    <>
                      <button
                        className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                        onClick={() => {
                          navigate("/challenges");
                          setOpenUserMenu(false);
                        }}
                      >
                        Challenges
                      </button>

                      <button
                        className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                        onClick={() => {
                          navigate("/vault");
                          setOpenUserMenu(false);
                        }}
                      >
                        {userRole === "org:admin" ? "Classroom Vault" : "File Vault"}
                      </button>

                      {userRole === "org:admin" && (
                        <button
                          className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                          onClick={() => {
                            navigate("/students");
                            setOpenUserMenu(false);
                          }}
                        >
                          Students
                        </button>
                      )}
                      {routes.some((route) => route.key === "completion") && userRole === "org:admin" && (
                        <button
                          type="button"
                          className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                          onClick={() => {
                            navigate("/completion");
                            setOpenUserMenu(false);
                          }}
                        >
                          Challenge completion
                        </button>
                      )}
                      {routes.some((route) => route.key === "gradebook") && userRole === "org:admin" && (
                        <button
                          type="button"
                          className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                          onClick={() => {
                            navigate("/gradebook");
                            setOpenUserMenu(false);
                          }}
                        >
                          Gradebook
                        </button>
                      )}
                      {userRole === "org:member" && (
                        <button
                          className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                          onClick={() => {
                            navigate("/profile");
                            setOpenUserMenu(false);
                          }}
                        >
                          Store Profile
                        </button>
                      )}

                      {userRole === "org:member" && (
                        <button
                          className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                          onClick={() => {
                            navigate("/settings");
                            setOpenUserMenu(false);
                          }}
                        >
                          Settings
                        </button>
                      )}
                    </>
                  )}
                  {userRole === "org:admin" && (
                    <button
                      className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                      onClick={() => {
                        navigate("/settings");
                        setOpenUserMenu(false);
                      }}
                    >
                      Billing & Seats
                    </button>
                  )}
                  <button
                    className="w-full text-left px-4 py-2 text-sm text-text-primary hover:bg-ui-muted"
                    onClick={() => {
                      setShowProfileDialog(true);
                      setOpenUserMenu(false);
                    }}
                  >
                    Profile
                  </button>

                  <a className="block px-4 py-2 text-sm hover:bg-ui-muted" href="/join-organization">My schools</a>
                  {(platformAdmin || platformMfaRequired) && <a className="block px-4 py-2 text-sm hover:bg-ui-muted" href="/platform">Platform administration</a>}
                  <div className="border-t border-ui-border my-1" />
                  <button
                    className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-ui-muted"
                    onClick={() => {
                      setOpenUserMenu(false);
                      logout();
                    }}
                  >
                    Logout
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Second Row - Classroom Switcher (Mobile only) */}
        <div className="md:hidden pb-2 w-full">
          <ClassroomSwitcher />
        </div>
      </div>

      {/* Profile Dialog */}
      <Dialog
        header="Profile"
        headerClassName="modal-header"
        visible={showProfileDialog}
        onHide={() => setShowProfileDialog(false)}
        modal
        className="modal w-full max-w-4xl"
        maskClassName="modal-mask"
        contentClassName="p-0"
        style={{ width: "90vw", maxWidth: "900px" }}
        pt={{
          headerTitle: { className: "modal-title" },
          footer: { className: "modal-footer" },
        }}
      >
        <div className="flex justify-center">
          <UserProfile
            appearance={{
              elements: {
                rootBox: "w-full",
                card: "bg-ui-surface border-noneshadow-md",
                cardBox: "w-full border-none",
                scrollBody: "p-0 border-none",
                headerTitle: "text-text-primary",
                headerSubtitle: "text-text-secondary",
                formButtonPrimary:
                  "bg-brand-teal text-text-primary hover:opacity-90",
                formFieldInput:
                  "bg-ui-surface border-ui-border text-text-primary",
                formFieldLabel: "text-text-secondary",
                navbarButton: "hidden",
                navbarButtonActive: "hidden",
                identityPreview: "bg-ui-muted border-ui-border",
                identityPreviewText: "text-text-primary",
                identityPreviewEditButton: "text-brand-teal hover:bg-ui-muted",
                tableHead: "bg-ui-muted text-text-secondary",
                tableRow: "border-ui-border",
                tableCell: "text-text-primary",
                badge: "bg-brand-teal text-text-primary",
                button: "bg-brand-teal text-text-primary hover:opacity-90",
                buttonDestructive: "bg-red-500 text-white hover:bg-red-600",
                input: "bg-ui-surface border-ui-border text-text-primary",
                selectButton:
                  "bg-ui-surface border-ui-border text-text-primary",
                modalContent: "bg-ui-surface border-ui-border",
                modalContentHeaderTitle: "text-text-primary",
                alertText: "text-text-primary",
                alertTextDanger: "text-red-500",
              },
              variables: {
                colorPrimary: "#78cfc4",
                colorText: "#111827",
                colorTextSecondary: "#4b5563",
                colorBackground: "#ffffff",
                colorInputBackground: "#ffffff",
                colorInputText: "#111827",
                borderRadius: "10px",
              },
            }}
          />
        </div>
      </Dialog>

    </header>
  );
}
