import { useEffect, useState, type FormEvent } from "react";
import { useClerk } from "@clerk/clerk-react";
import { useLocation } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import TeachingControls from "../components/TeachingControls";
import TeachingTeam from "@/components/TeachingTeam";
import TeacherManagement from "./TeacherManagement";
import {
  schoolRequest,
  requestMessage,
  fundingLabels,
  type Teacher,
  type Funding,
} from "@/services/platform";

interface School {
  _id: string;
  name: string;
  fundingMode: Funding;
  teachers: number;
  teacherIds: string[];
  rooms: number;
  students: number;
  seats: number;
  used: number;
}
interface Details {
  teachers: Teacher[];
  rooms: {
    _id: string;
    name: string;
    ownership: string;
    fundingMode: Funding;
    students: number;
    closesAt?: string;
  }[];
  pools: { teacherId?: string; totalSeats: number; usedSeats: number }[];
  pending: { id: string; emailAddress: string }[];
}
interface Activity {
  _id: string;
  actor: string;
  organization?: string;
  classroomId?: string;
  action: string;
  status?: number;
  at: string;
  target?: string;
}
const field =
  "px-3 py-2.5 min-w-0 rounded-lg border border-ui-border bg-ui-surface text-text-primary";
const panel =
  "card bg-ui-surface rounded-xl border border-ui-border p-5 space-y-4";
const row = "flex items-center flex-wrap gap-3 border-t border-ui-border pt-4";
const line = "flex flex-wrap items-center gap-3";
const root = "/platform/organizations";
function enter(school: string, path: string, room?: string) {
  sessionStorage.setItem("scaleSchool", school);
  if (room) sessionStorage.setItem("scaleRoom", room);
  else sessionStorage.removeItem("scaleRoom");
  window.location.assign(path);
}
export function SupportBanner() {
  const { organization, activeClassroom } = useAuth();
  const location = useLocation();
  const id = sessionStorage.getItem("scaleSchool");
  if (!id || location.pathname === "/platform") return null;
  return (
    <div className="fixed bottom-3 left-1/2 -translate-x-1/2 z-[1100] bg-amber-100 text-amber-950 border border-amber-300 shadow-lg rounded-xl px-4 py-2 text-sm flex gap-4 items-center w-max max-w-[95vw]">
      <span>
        <b>Platform support</b> · {organization?.name}{" "}
        {activeClassroom && " / " + activeClassroom.name} · Logged as you
      </span>
      <a
        className="underline font-bold whitespace-nowrap"
        href={"/platform?school=" + id}
      >
        Exit support
      </a>
    </div>
  );
}

function FundingSelect({ mode }: { mode?: Funding }) {
  return (
    <select
      name="fundingMode"
      aria-label="Funding for new classrooms"
      className={field}
      required
      defaultValue={mode || ""}
    >
      <option disabled value="">
        Choose funding
      </option>
      {Object.entries(fundingLabels).map(([value, label]) => (
        <option value={value} key={value}>
          {label}
        </option>
      ))}
    </select>
  );
}
function values(e: FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget));
}

export default function Platform() {
  const { platformAdmin, platformMfaRequired, isLoading, logout, authError } =
    useAuth();
  const clerk = useClerk();
  const [schools, setSchools] = useState<School[]>();
  const [events, setEvents] = useState<Activity[]>();
  const [detail, setDetail] = useState<Details>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [team, setTeam] = useState("");
  const [revision, refresh] = useState(0);
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
  const params = new URLSearchParams(window.location.search);
  const id = params.get("school");
  const activity = params.has("events");
  const teacherPage = params.has("teachers");
  const path = root + "/" + id;
  const school = schools?.find((s) => s._id === id);
  const matches = (text: string) =>
    text.toLowerCase().includes(search.trim().toLowerCase());
  useEffect(() => {
    sessionStorage.removeItem("scaleSchool");
    sessionStorage.removeItem("scaleRoom");
    if (!platformAdmin || teacherPage) return;
    let active = true;
    Promise.all([
      schoolRequest<School[]>(root),
      id ? schoolRequest<Details>(path) : null,
      activity ? schoolRequest<Activity[]>("/platform/events") : null,
    ])
      .then(([list, data, log]) => {
        if (!active) return;
        setSchools(list);
        setLoadedAt(Date.now());
        if (data) setDetail(data);
        if (log) setEvents(log);
      })
      .catch((err) => {
        if (active) setError(requestMessage(err));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [platformAdmin, teacherPage, id, path, activity, revision]);
  async function change(
    url: string,
    method: string,
    data?: unknown,
    schoolId?: string,
    form?: HTMLFormElement,
  ) {
    if (busy) return;
    setError("");
    setMessage("");
    setBusy(true);
    try {
      const result = await schoolRequest<{ duplicate?: boolean; _id?: string }>(
        url,
        method,
        data,
        schoolId,
      );
      if (url === root && result._id) {
        window.location.assign("/platform?school=" + result._id);
        return;
      }
      form?.reset();
      setMessage(
        result?.duplicate
          ? "This reference was already credited."
          : "Changes saved.",
      );
      refresh((n) => n + 1);
    } catch (err) {
      setError(requestMessage(err));
      setBusy(false);
    }
  }
  if (isLoading) return <p className="p-10">Verifying platform access…</p>;
  if (!platformAdmin)
    return (
      <main className="max-w-lg mx-auto p-8 space-y-5 text-text-primary">
        <h1 className="heading-xl">Platform administration</h1>
        <p>
          {platformMfaRequired
            ? "Enable two-factor authentication in your account and sign in again with both factors."
            : authError || "This account does not have platform access."}
        </p>
        {platformMfaRequired && (
          <button
            className="btn-outline"
            onClick={() => clerk.openUserProfile()}
          >
            Account security
          </button>
        )}
        <a className="btn-outline" href="/join-organization">
          My schools
        </a>{" "}
        <button className="btn-blue" onClick={logout}>
          Sign out
        </button>
      </main>
    );
  const navigation = (
    <nav className={line}>
      <a className="font-bold tracking-widest mr-auto" href="/platform">
        SCALE{" "}
        <span className="text-text-muted font-normal tracking-normal">
          {" "}
          / Administration
        </span>
      </a>
      <a className="hover:underline" href="/platform">
        Schools
      </a>
      <a
        className={
          teacherPage ? "font-semibold text-text-brand" : "hover:underline"
        }
        href="/platform?teachers"
        aria-current={teacherPage ? "page" : undefined}
      >
        Teacher Management
      </a>
      <a className="hover:underline" href="/platform?events">
        Activity
      </a>
      <a className="hover:underline" href="/join-organization">
        My workspace
      </a>
      <button className="btn-outline" onClick={logout}>
        Sign out
      </button>
    </nav>
  );
  if (teacherPage) {
    return (
      <main className="teacher-console max-w-6xl mx-auto space-y-6 text-text-primary">
        {navigation}
        <TeacherManagement initialSchool={id || ""} />
      </main>
    );
  }
  return (
    <main className="max-w-6xl mx-auto px-5 py-8 md:py-12 space-y-6 text-text-primary">
      {navigation}
      <div className={line}>
        <h1 className="heading-xl flex-1">
          {activity
            ? "Platform activity"
            : school?.name || (id ? "School" : "Schools")}
        </h1>
        <input
          className={field}
          type="search"
          aria-label="Search"
          placeholder={
            activity
              ? "Filter activity"
              : id
                ? "Classroom or teacher"
                : "Search schools"
          }
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {(error || message) && (
        <div
          role={error ? "alert" : "status"}
          className={
            "sticky top-2 z-10 p-3 rounded-lg shadow " +
            (error ? "bg-red-100 text-red-900" : "bg-teal-100 text-teal-900")
          }
        >
          {error || message}
          <button
            className="float-right underline"
            onClick={() => {
              setError("");
              setMessage("");
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      {!schools && !error && <p>Loading schools…</p>}
      {activity && (
        <section className={panel}>
          <h2 className="font-semibold">Last 150 requests</h2>
          {events?.map((event) => {
            const name = schools?.find(
              (s) => s._id === event.organization,
            )?.name;
            if (
              !matches(
                [
                  event.actor,
                  event.action,
                  event.classroomId,
                  name,
                  event.target,
                ].join(" "),
              )
            )
              return null;
            return (
              <div className={row} key={event._id}>
                <div className="flex-1 text-sm break-all">
                  <strong>{event.action}</strong>
                  <p>
                    {[event.actor, name, event.classroomId, event.target]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <time className="text-sm text-text-muted">
                  {new Date(event.at).toLocaleString()}
                </time>
                <strong>{event.status || "Pending"}</strong>
              </div>
            );
          })}
        </section>
      )}
      {!activity && !id && schools && (
        <>
          <TeachingControls level="platform" path="/platform/teaching-tools" />
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {(["teachers", "rooms", "students", "seats"] as const).map(
              (key, i) => (
                <div className={panel} key={key}>
                  <p className="text-sm text-text-muted">
                    {
                      [
                        "Teachers",
                        "Classrooms",
                        "Enrollments",
                        "Prepaid seats",
                      ][i]
                    }
                  </p>
                  <strong className="text-3xl">
                    {key === "teachers"
                      ? new Set(schools.flatMap((s) => s.teacherIds)).size
                      : schools.reduce((sum, s) => sum + s[key], 0)}
                  </strong>
                </div>
              ),
            )}
          </div>
          <section className={panel}>
            <h2 className="font-semibold">School directory</h2>
            {!schools.length && (
              <p className="text-text-muted">
                Create your first school below to start inviting teachers.
              </p>
            )}
            {schools
              .filter((s) => matches(s.name))
              .map((s) => (
                <a
                  key={s._id}
                  className={row + " hover:underline"}
                  href={"/platform?school=" + s._id}
                >
                  <div className="flex-1">
                    <strong>{s.name}</strong>
                    <p className="text-sm text-text-muted">
                      {fundingLabels[s.fundingMode]}
                    </p>
                  </div>
                  <span>
                    {s.teachers} teachers · {s.rooms} classrooms · {s.students}{" "}
                    enrollments · {s.used}/{s.seats} seats used
                  </span>
                  <span>→</span>
                </a>
              ))}
          </section>
          <form
            className={panel}
            onSubmit={(e) => change(root, "POST", values(e))}
          >
            <h2 className="font-semibold">Add a school</h2>
            <div className={line}>
              <input
                name="name"
                className={field + " flex-1"}
                required
                placeholder="School name"
                aria-label="School name"
              />
              <FundingSelect />
              <button disabled={busy} className="btn-blue">
                Create school
              </button>
            </div>
          </form>
        </>
      )}
      {school && detail && (
        <>
          <TeachingControls key={school._id} level="organization" path={path + "/teaching-tools"} />
          <form
            className={panel}
            onSubmit={(e) => change(path, "PATCH", values(e))}
          >
            <h2 className="font-semibold">School settings</h2>
            <div className={line}>
              <input
                className={field + " flex-1"}
                aria-label="School name"
                name="name"
                required
                defaultValue={school.name}
              />
              <FundingSelect mode={school.fundingMode} />
              <button className="btn-blue" disabled={busy}>
                Save settings
              </button>
            </div>
            <p className="text-sm text-text-muted">
              Funding changes apply only to new classrooms. With prepaid seats,
              students pay when no seat is available.
            </p>
          </form>
          <section className={panel}>
            <div className={line}>
              <h2 className="font-semibold mr-auto">
                Teachers · {detail.teachers.length}
              </h2>
              <a
                className="text-text-brand underline text-sm"
                href={"/platform?teachers&school=" + school._id}
              >
                Teacher Management
              </a>
            </div>
            <form
              className={line}
              onSubmit={(e) =>
                change(
                  path + "/invitations",
                  "POST",
                  values(e),
                  undefined,
                  e.currentTarget,
                )
              }
            >
              <input
                className={field + " flex-1"}
                name="email"
                type="email"
                aria-label="Teacher email"
                placeholder="Teacher email"
                required
              />
              <button className="btn-blue" disabled={busy}>
                Invite teacher
              </button>
            </form>
            {detail.pending
              .filter((inv) => matches(inv.emailAddress))
              .map((inv) => (
                <div key={inv.id} className={row}>
                  <p className="flex-1 break-all">
                    {inv.emailAddress} · Pending
                  </p>
                  <button
                    className="btn-outline"
                    disabled={busy}
                    onClick={() =>
                      change(
                        path + "/invitations/" + inv.id + "?resend=true",
                        "DELETE",
                      )
                    }
                  >
                    Resend
                  </button>
                  <button
                    className="btn-outline"
                    disabled={busy}
                    onClick={() =>
                      change(path + "/invitations/" + inv.id, "DELETE")
                    }
                  >
                    Cancel invitation
                  </button>
                </div>
              ))}
            {detail.teachers
              .filter((t) => matches(t.name + " " + t.email))
              .map((t) => (
                <div key={t._id} className={row}>
                  <div className="flex-1 break-all">
                    <strong>{t.name}</strong>
                    <p className="text-sm text-text-muted">{t.email}</p>
                  </div>
                  <button
                    className="btn-outline"
                    disabled={busy}
                    onClick={() =>
                      window.confirm(
                        "Revoke school access for " + t.name + "?",
                      ) && change(path + "/teachers/" + t._id, "DELETE")
                    }
                  >
                    Revoke access
                  </button>
                </div>
              ))}
          </section>
          <section className={panel}>
            <h2 className="font-semibold">
              Classrooms · {detail.rooms.length}
            </h2>
            {detail.teachers.length === 0 ? (
              <p>Invite a teacher to own the first classroom.</p>
            ) : (
              <form
                className={line}
                onSubmit={(e) =>
                  change(
                    "/admin/class",
                    "POST",
                    values(e),
                    school._id,
                    e.currentTarget,
                  )
                }
              >
                <input
                  name="name"
                  required
                  className={field + " flex-1"}
                  aria-label="Classroom name"
                  placeholder="Classroom name"
                />
                <select
                  className={field}
                  name="ownerId"
                  required
                  defaultValue=""
                  aria-label="Owner"
                >
                  <option disabled value="">
                    Select owner
                  </option>
                  {detail.teachers.map((t) => (
                    <option key={t._id} value={t._id}>
                      {t.name} · {t.email}
                    </option>
                  ))}
                </select>
                <button disabled={busy} className="btn-blue">
                  Create classroom
                </button>
              </form>
            )}
            {detail.rooms.map((r) => {
              const owner = detail.teachers.find((t) => t._id === r.ownership);
              if (!matches([r.name, owner?.name, owner?.email].join(" ")))
                return null;
              return (
                <div className="space-y-3" key={r._id}>
                  <div className={row}>
                    <div className="flex-1">
                      <strong>{r.name}</strong> ·{" "}
                      {r.closesAt && Date.parse(r.closesAt) <= loadedAt
                        ? "Closed"
                        : "Open"}
                      <p className="text-sm text-text-muted">
                        {owner?.name || "Unassigned"} · {r.students} enrolled ·{" "}
                        {fundingLabels[r.fundingMode]}
                      </p>
                    </div>
                    <button
                      className="btn-outline"
                      aria-expanded={team === r._id}
                      onClick={() => setTeam(team === r._id ? "" : r._id)}
                    >
                      Teachers
                    </button>
                    <button
                      className="btn-outline"
                      onClick={() =>
                        enter(
                          school._id,
                          "/classroom/" + r._id + "?tab=closure",
                          r._id,
                        )
                      }
                    >
                      Closure
                    </button>
                    <button
                      className="btn-teal"
                      onClick={() => enter(school._id, "/", r._id)}
                    >
                      Open classroom
                    </button>
                  </div>
                  <TeachingControls level="classroomAdmin" path={path + "/classrooms/" + r._id + "/teaching-tools"} />
                  {team === r._id && (
                    <TeachingTeam
                      room={r._id}
                      school={school._id}
                      onTransfer={() => refresh((n) => n + 1)}
                    />
                  )}
                </div>
              );
            })}
          </section>
          <section className={panel}>
            <h2 className="font-semibold">Seats and payments</h2>
            {[
              ...new Set([
                school.fundingMode,
                ...detail.rooms.map((r) => r.fundingMode),
              ]),
            ].map((mode) =>
              mode === "student" ? (
                <p key={mode}>Student-paid classrooms use individual passes.</p>
              ) : (
                (mode === "shared" ? [null] : detail.teachers).map((t) => {
                  const pool = detail.pools.find(
                    (p) => (p.teacherId || null) === (t?._id || null),
                  );
                  return (
                    <div className="space-y-3" key={t?._id || mode}>
                      <div className={row}>
                        <span className="flex-1">
                          <strong>{t?.name || "Shared seats"}</strong> ·{" "}
                          {pool?.usedSeats || 0} of {pool?.totalSeats || 0} used
                        </span>
                        <button
                          className="btn-outline"
                          onClick={() =>
                            enter(
                              school._id,
                              "/settings?tab=billing&pool=" +
                                mode +
                                (t ? "&teacher=" + t._id : ""),
                            )
                          }
                        >
                          Purchases and reservations
                        </button>
                      </div>
                      <form
                        className={line}
                        onSubmit={(e) => {
                          const data = values(e);
                          if (
                            window.confirm(
                              "Credit " +
                                data.quantity +
                                " seats to " +
                                (t?.name || school.name) +
                                "?",
                            )
                          )
                            void change(
                              path + "/credits",
                              "POST",
                              {
                                ...data,
                                teacherId: t?._id,
                                quantity: Number(data.quantity),
                              },
                              undefined,
                              e.currentTarget,
                            );
                        }}
                      >
                        <input
                          className={field + " w-28"}
                          type="number"
                          min="1"
                          name="quantity"
                          placeholder="Seats"
                          aria-label="Seats"
                          required
                        />
                        <input
                          className={field + " flex-1"}
                          name="referenceId"
                          placeholder="Unique credit reference"
                          aria-label="Unique credit reference"
                          required
                        />
                        <button disabled={busy} className="btn-outline">
                          Issue credit
                        </button>
                      </form>
                    </div>
                  );
                })
              ),
            )}
          </section>
        </>
      )}
    </main>
  );
}
