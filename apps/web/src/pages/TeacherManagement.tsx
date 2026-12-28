import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Building2,
  ChevronRight,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Ticket,
  UserPlus,
  X,
} from "lucide-react";
import {
  fundingLabels,
  requestMessage,
  schoolRequest,
  type Funding,
  type Teacher,
} from "@/services/platform";
import TeacherSeats from "./TeacherSeats";

type Staff = Teacher & { suspended: boolean; owned: number };
type Invitation = { id: string; emailAddress: string; expiresAt?: number };
type School = {
  _id: string;
  name: string;
  fundingMode: Funding;
  modes: Funding[];
  teachers: Staff[];
  pending: Invitation[];
  pools: {
    teacherId: string | null;
    floatingAvailable: number;
    totalSeats: number;
  }[];
};
type Row = {
  school: School;
  teacher?: Staff;
  invite?: Invitation;
  email: string;
  status: "Active" | "Pending" | "Suspended";
};
type Action =
  | "Resend"
  | "Cancel invitation"
  | "Suspend access"
  | "Restore access"
  | "Revoke access";
type DialogState =
  | { kind: "invite"; email?: string; schoolId?: string; teacherId?: string }
  | { kind: "school"; school?: School }
  | { kind: "manage"; row: Row }
  | { kind: "confirm"; row: Row; action: Action }
  | { kind: "seats"; school: School; teacher?: Staff };

const root = "/platform/organizations";
const field =
  "px-3 py-2.5 min-w-0 max-w-full rounded-md border border-ui-border bg-ui-surface text-text-primary text-sm";
const small = "text-sm text-text-secondary";
const badge = {
  Active: "bg-[#e3f6f0] text-[#146453] dark:bg-[#133d33] dark:text-[#a2eed8]",
  Pending: "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  Suspended:
    "bg-[#fbe9e9] text-[#9e3030] dark:bg-[#451c27] dark:text-[#fbbcc0]",
};
function Status({ status }: { status: Row["status"] }) {
  return (
    <span
      className={
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium " +
        badge[status]
      }
    >
      <span className="size-1.5 rounded-full bg-current" />
      {status}
    </span>
  );
}

function Modal({
  title,
  close,
  busy,
  children,
}: {
  title: string;
  close: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  const element = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = element.current!;
    if (node.showModal) node.showModal();
    else node.setAttribute("open", "");
    return () => node.close?.();
  }, []);
  return (
    <dialog
      ref={element}
      aria-labelledby="teacher-modal-title"
      className="m-auto w-[min(32rem,94vw)] max-h-[88dvh] rounded-xl text-text-primary bg-ui-surface shadow-lg backdrop:bg-slate-950/45"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="flex items-center justify-between border-b border-ui-border px-[1.4rem] py-[1.1rem]">
        <h2 className="heading-md" id="teacher-modal-title">
          {title}
        </h2>
        <button
          aria-label="Close"
          className="p-1 rounded hover:bg-ui-muted"
          disabled={busy}
          onClick={close}
        >
          <X size={20} />
        </button>
      </div>
      <div className="space-y-4 p-[1.4rem]">{children}</div>
    </dialog>
  );
}

function SchoolFields({ school }: { school?: School }) {
  return (
    <>
      <label className="block text-sm font-medium">
        Institution name
        <input
          name="name"
          className={field + " w-full mt-1"}
          defaultValue={school?.name}
          maxLength={150}
          required
        />
      </label>
      <label className="block text-sm font-medium">
        Funding for new classrooms
        <select
          name="fundingMode"
          aria-label="Funding for new classrooms"
          className={field + " w-full mt-1"}
          defaultValue={school?.fundingMode || "shared"}
        >
          {Object.entries(fundingLabels).map(([v, label]) => (
            <option value={v} key={v}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p className={small}>
        Share seats across the school, keep a separate balance for each
        professor, or have students pay individually. Existing classrooms keep
        their funding rules.
      </p>
    </>
  );
}

function directoryRows(schools: School[]): Row[] {
  return schools.flatMap((school) => [
    ...school.teachers.map(
      (teacher): Row => ({
        school,
        teacher,
        email: teacher.email || "",
        status: teacher.suspended ? "Suspended" : "Active",
      }),
    ),
    ...school.pending.map(
      (invite): Row => ({
        school,
        invite,
        email: invite.emailAddress,
        status: "Pending",
      }),
    ),
  ]);
}

function unavailableSchools(rows: Row[], email: string, teacherId?: string) {
  const address = email.trim().toLowerCase();
  return new Set(
    rows
      .filter(
        (row) =>
          (teacherId && row.teacher?._id === teacherId) ||
          (address && row.email.trim().toLowerCase() === address),
      )
      .map((row) => row.school._id),
  );
}

function canGrant(school: School, teacher?: Staff) {
  return (
    !teacher?.suspended &&
    school.modes.includes(teacher ? "professor" : "shared")
  );
}

function balanceTargets(school: School, teacher?: Staff) {
  const balances: {
    name: string;
    teacher?: Staff;
    available: number;
    historyOnly: boolean;
  }[] = [];
  function addBalance(owner?: Staff) {
    const pool = school.pools.find((p) => p.teacherId === (owner?._id ?? null));
    const historyOnly = !canGrant(school, owner);
    if (historyOnly && !pool) return;
    balances.push({
      name: owner ? "Professor" : "Shared",
      teacher: owner,
      available: pool?.floatingAvailable || 0,
      historyOnly,
    });
  }
  addBalance();
  if (teacher) addBalance(teacher);
  return balances;
}

export default function TeacherManagement({
  initialSchool,
}: {
  initialSchool: string;
}) {
  const [schools, setSchools] = useState<School[]>();
  const [filter, setFilter] = useState(initialSchool);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("All");
  const [dialog, setDialog] = useState<DialogState>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = () => {
    setLoading(true);
    setLoadError("");
    setRevision((n) => n + 1);
  };
  const open = (next?: DialogState) => {
    setError("");
    setDialog(next);
  };
  const resetFilters = () => {
    setStatus("All");
    setSearch("");
    setFilter("");
  };
  const finish = (text: string) => {
    setNotice(text);
    open();
    refresh();
  };
  useEffect(() => {
    let active = true;
    schoolRequest<School[]>("/platform/teachers")
      .then((data) => {
        if (active) setSchools(data);
      })
      .catch((err) => {
        if (active) setLoadError(requestMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [revision]);

  const rows = directoryRows(schools || []);
  const selected = schools?.find((s) => s._id === filter);
  const filtered = rows.filter(
    (r) =>
      (!filter || r.school._id === filter) &&
      [r.teacher?.name, r.email, r.school.name]
        .join(" ")
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const visible = filtered.filter(
    (row) => status === "All" || row.status === status,
  );
  const locked = busy || loading || !!loadError;
  async function submit(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(requestMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(row: Row, action: Action) {
    const path = root + "/" + row.school._id;
    if (row.invite) {
      try {
        await schoolRequest(
          path +
            "/invitations/" +
            encodeURIComponent(row.invite.id) +
            (action === "Resend" ? "?resend=true" : ""),
          "DELETE",
        );
      } catch (err) {
        refresh();
        throw err;
      }
      finish(
        (action === "Resend"
          ? "Invitation resent to "
          : "Invitation canceled for ") +
          row.email +
          ".",
      );
    } else if (row.teacher) {
      const revoke = action === "Revoke access";
      await schoolRequest(
        path + "/teachers/" + row.teacher._id,
        revoke ? "DELETE" : "PATCH",
        revoke ? undefined : { suspended: action === "Suspend access" },
      );
      const verb = revoke
        ? "Revoked"
        : action === "Suspend access"
          ? "Suspended"
          : "Restored";
      finish(
        verb + " access for " + row.email + " at " + row.school.name + ".",
      );
    }
  }

  function formTitle() {
    if (!dialog) return "";
    switch (dialog.kind) {
      case "invite":
        return "Invite teacher";
      case "school":
        return dialog.school ? "Edit institution" : "Add institution";
      case "seats":
        return "Complimentary student seats";
      case "manage":
        return dialog.row.teacher ? "Manage teacher" : "Manage invitation";
      case "confirm":
        return dialog.action + "?";
    }
  }

  function content() {
    if (!dialog || !schools) return;
    if (dialog.kind === "invite" || dialog.kind === "school") {
      const inviting = dialog.kind === "invite";
      const unavailable = inviting
        ? unavailableSchools(rows, dialog.email || "", dialog.teacherId)
        : new Set<string>();
      const existing = inviting ? undefined : dialog.school;
      const creating = inviting ? dialog.schoolId === "new" : !existing;
      return (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const email = String(data.get("email") || "")
              .trim()
              .toLowerCase();
            void submit(async () => {
              let schoolId = inviting ? dialog.schoolId : existing?._id;
              if (!inviting || creating) {
                const result = await schoolRequest<School>(
                  existing ? root + "/" + existing._id : root,
                  existing ? "PATCH" : "POST",
                  {
                    name: data.get("name"),
                    fundingMode: data.get("fundingMode"),
                  },
                );
                schoolId = result._id;
                if (!existing) {
                  setSchools((previous) => [
                    ...(previous || []),
                    {
                      ...result,
                      modes: [result.fundingMode],
                      teachers: [],
                      pending: [],
                      pools: [],
                    },
                  ]);
                  if (inviting) {
                    open({ ...dialog, email, schoolId });
                    setNotice(result.name + " created.");
                  }
                }
              }
              if (inviting) {
                if (!schoolId) throw Error("Select an institution.");
                await schoolRequest(
                  root + "/" + schoolId + "/invitations",
                  "POST",
                  { email },
                );
              }
              setFilter(schoolId || "");
              setStatus("All");
              setSearch("");
              finish(
                inviting
                  ? "Invitation sent to " + email + "."
                  : existing
                    ? "Institution updated."
                    : "Institution created. You can now invite a teacher.",
              );
            });
          }}
        >
          {inviting && (
            <>
              <label className="block text-sm font-medium">
                Teacher email
                <input
                  name="email"
                  type="email"
                  required
                  maxLength={254}
                  placeholder="teacher@university.edu"
                  className={field + " w-full mt-1"}
                  value={dialog.email || ""}
                  onChange={(event) => {
                    const email = event.target.value;
                    const blocked = unavailableSchools(
                      rows,
                      email,
                      dialog.teacherId,
                    );
                    setDialog({
                      ...dialog,
                      email,
                      schoolId: blocked.has(dialog.schoolId || "")
                        ? ""
                        : dialog.schoolId,
                    });
                  }}
                />
              </label>
              <label className="block text-sm font-medium">
                Institution
                <select
                  required
                  className={field + " w-full mt-1"}
                  aria-label="Institution"
                  value={dialog.schoolId || ""}
                  onChange={(e) =>
                    setDialog({ ...dialog, schoolId: e.target.value })
                  }
                >
                  <option disabled value="">
                    Select an institution
                  </option>
                  {schools
                    .filter((s) => !unavailable.has(s._id))
                    .map((s) => (
                      <option key={s._id} value={s._id}>
                        {s.name}
                      </option>
                    ))}
                  <option value="new">+ Create a new institution</option>
                </select>
              </label>
              {unavailable.size > 0 && (
                <p className={small}>
                  Institutions with an existing membership or pending invitation
                  are hidden.
                </p>
              )}
            </>
          )}
          {(!inviting || creating) && <SchoolFields school={existing} />}
          {inviting && (
            <p className={small}>
              Clerk will email an invitation. Once accepted, the teacher can
              create unlimited classrooms at this institution.
            </p>
          )}
          <button className="btn-blue w-full" disabled={busy}>
            {busy
              ? "Saving…"
              : inviting
                ? creating
                  ? "Create and send invitation"
                  : "Send invitation"
                : "Save institution"}
          </button>
        </form>
      );
    }
    if (dialog.kind === "seats")
      return (
        <TeacherSeats
          school={dialog.school}
          teacher={dialog.teacher}
          canGrant={canGrant(dialog.school, dialog.teacher)}
          busy={busy}
          submit={submit}
          finish={finish}
        />
      );
    const { row } = dialog;
    const { school, teacher, invite } = row;
    const balances = balanceTargets(school, teacher);
    const actions: Action[] = invite
      ? ["Resend", "Cancel invitation"]
      : [
          teacher?.suspended ? "Restore access" : "Suspend access",
          "Revoke access",
        ];
    const descriptions: Record<Action, string> = {
      Resend:
        "This cancels the old link and sends a new invitation to the same address.",
      "Cancel invitation":
        "The invitation link will stop working. No access will be granted.",
      "Suspend access":
        "The teacher will lose access to this institution until restored. Classroom assignments and seat balances stay intact.",
      "Restore access":
        "The teacher will regain access to this institution and their assigned classrooms.",
      "Revoke access":
        "This removes the teacher’s membership and co-teaching assignments here. They will need a new invitation to return. Their other institutions are unaffected.",
    };
    return (
      <>
        <div className="space-y-1 break-words">
          <Status status={row.status} />
          {teacher && <p className="font-semibold text-lg">{teacher.name}</p>}
          <p className={small}>{row.email}</p>
          <p className="font-medium">{school.name}</p>
        </div>
        {dialog.kind === "confirm" ? (
          <>
            <p className={small}>{descriptions[dialog.action]}</p>
            <div className="flex justify-end gap-3">
              <button
                className="btn-outline"
                disabled={busy}
                onClick={() => open({ kind: "manage", row })}
              >
                Back
              </button>
              <button
                className={
                  ["Restore access", "Resend"].includes(dialog.action)
                    ? "btn-blue"
                    : "btn-blue bg-red-700 text-white"
                }
                disabled={busy}
                onClick={() => void submit(() => confirm(row, dialog.action))}
              >
                {busy ? "Saving…" : dialog.action}
              </button>
            </div>
          </>
        ) : (
          <>
            {invite?.expiresAt && (
              <p className={small}>
                Invitation expires{" "}
                {new Date(invite.expiresAt).toLocaleDateString()}
              </p>
            )}
            <div className="border-y border-ui-border py-3 space-y-2 text-sm">
              <div className="flex justify-between gap-2">
                <span>{fundingLabels[school.fundingMode]}</span>
                <button
                  className="text-text-brand underline"
                  onClick={() => open({ kind: "school", school })}
                >
                  Edit institution
                </button>
              </div>
              {teacher && (
                <a
                  href={"/platform?school=" + school._id}
                  className="flex justify-between gap-2 text-text-brand"
                >
                  {teacher.owned} owned classrooms · Manage assignments{" "}
                  <ChevronRight size={16} />
                </a>
              )}
              {teacher && (
                <button
                  className="text-text-brand underline"
                  onClick={() =>
                    open({
                      kind: "invite",
                      email: row.email,
                      teacherId: teacher._id,
                    })
                  }
                >
                  Invite to another institution
                </button>
              )}
            </div>
            {teacher && (
              <section className="space-y-2">
                <h3 className="font-semibold">Complimentary student seats</h3>
                {!balances.length && (
                  <p className={small}>
                    Student payments only. Choose prepaid funding for new
                    classrooms in institution settings.
                  </p>
                )}
                {balances.map((b) => (
                  <div
                    key={b.name}
                    className="flex justify-between items-center gap-2 text-sm"
                  >
                    <span>
                      {b.name} · {b.available} available
                    </span>
                    <button
                      className="btn-outline text-sm"
                      onClick={() =>
                        open({ kind: "seats", school, teacher: b.teacher })
                      }
                    >
                      {b.historyOnly ? "View history" : "Manage seats"}
                    </button>
                  </div>
                ))}
              </section>
            )}
            <div className="flex flex-wrap gap-3 pt-2">
              {actions.map((action) => (
                <button
                  key={action}
                  className={
                    action === actions[0]
                      ? "btn-blue"
                      : "btn-outline text-red-700 dark:text-red-300"
                  }
                  disabled={action === "Revoke access" && !!teacher?.owned}
                  onClick={() => open({ kind: "confirm", row, action })}
                >
                  {action}
                </button>
              ))}
            </div>
            {!!teacher?.owned && (
              <p className={small}>
                Transfer owned classrooms before revoking access. You can
                suspend access immediately.
              </p>
            )}
          </>
        )}
      </>
    );
  }

  return (
    <div className="space-y-5 [&_button:disabled]:opacity-50 [&_button:disabled]:cursor-not-allowed">
      <div className="teacher-actions">
        <div className="mr-auto">
          <h1 className="heading-xl">Teacher Management</h1>
          <p className={small + " mt-1"}>
            Manage teaching access and student seats by institution.
          </p>
        </div>
        <button
          className="btn-outline"
          disabled={locked}
          onClick={() => open({ kind: "school" })}
        >
          <Plus size={17} />
          Add institution
        </button>
        <button
          className="btn-blue"
          disabled={locked}
          onClick={() =>
            open({
              kind: "invite",
              schoolId: selected?._id || (schools?.length === 0 ? "new" : ""),
            })
          }
        >
          <UserPlus size={17} />
          Invite teacher
        </button>
      </div>
      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-md p-3 text-sm bg-[#e3f6f0] text-[#144d42]"
        >
          {notice}
          <button aria-label="Dismiss" onClick={() => setNotice("")}>
            <X size={16} />
          </button>
        </div>
      )}
      {loadError && (
        <p role="alert" className="text-red-700 dark:text-red-300">
          {loadError}{" "}
          <button className="underline" onClick={refresh}>
            Try again
          </button>
        </p>
      )}
      <section className="bg-ui-surface overflow-hidden rounded-lg border border-ui-border shadow-xs">
        <div className="teacher-filters">
          <div className="teacher-search relative">
            <Search
              className="absolute top-[13px] left-[13px] text-text-secondary"
              size={17}
            />
            <input
              className="teacher-search-input"
              aria-label="Search teachers"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, email or institution"
            />
          </div>
          <select
            className={field}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter by institution"
          >
            <option value="">All institutions</option>
            {schools?.map((s) => (
              <option value={s._id} key={s._id}>
                {s.name}
              </option>
            ))}
          </select>
          <button
            className="btn-outline p-2.5"
            disabled={loading}
            aria-label="Refresh teachers"
            title="Refresh teachers"
            onClick={refresh}
          >
            <RefreshCw size={17} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
        {selected && (
          <div className="flex flex-wrap items-center gap-3 bg-ui-bg px-5 py-3 text-sm">
            <Building2 size={17} />
            <span className="mr-auto">
              {selected.name} · {fundingLabels[selected.fundingMode]}
            </span>
            <button
              className="underline text-text-brand"
              disabled={locked}
              onClick={() => open({ kind: "school", school: selected })}
            >
              Edit institution
            </button>
            {balanceTargets(selected).length > 0 && (
              <button
                className="underline text-text-brand"
                disabled={locked}
                onClick={() => open({ kind: "seats", school: selected })}
              >
                Shared seats
              </button>
            )}
            <a
              href={"/platform?school=" + selected._id}
              className="underline text-text-brand"
            >
              Classrooms
            </a>
          </div>
        )}
        <div className="teacher-tabs border-ui-border">
          {["All", "Active", "Pending", "Suspended"].map((label) => (
            <button
              className={
                "flex items-center font-medium " +
                (label === status
                  ? "border-brand-blue text-text-brand"
                  : "border-transparent text-text-secondary")
              }
              key={label}
              aria-pressed={label === status}
              onClick={() => setStatus(label)}
            >
              {label}
              <span className="text-xs rounded-md bg-ui-muted px-1.5 py-0.5 tabular-nums">
                {label === "All"
                  ? filtered.length
                  : filtered.filter((r) => r.status === label).length}
              </span>
            </button>
          ))}
        </div>
        {loading && (
          <p className={small + " p-5"} role="status">
            Loading teacher memberships…
          </p>
        )}
        {!loading && !loadError && !visible.length && (
          <div className="py-14 px-5 text-center space-y-2">
            <Mail className="mx-auto text-text-brand mb-4" size={30} />
            <h2 className="font-semibold">
              {rows.length
                ? "No matching teachers"
                : "Invite your first teacher"}
            </h2>
            {rows.length ? (
              <button
                className="underline text-text-brand"
                onClick={resetFilters}
              >
                Clear filters
              </button>
            ) : (
              <p className={small}>
                Select an existing institution or create one when sending the
                invitation.
              </p>
            )}
          </div>
        )}
        {!loading && !loadError && !!visible.length && (
          <>
            <div className="faculty-columns faculty-heading bg-ui-bg text-xs font-semibold text-text-secondary uppercase tracking-wide">
              <span>Teacher</span>
              <span>Institution</span>
              <span>Access</span>
              <span>Available seats</span>
            </div>
            {visible.map((row) => {
              const { teacher, invite, school } = row;
              const targets = balanceTargets(school, teacher);
              return (
                <div
                  className="faculty-columns faculty-entry border-t border-ui-border text-sm hover:bg-ui-bg/60"
                  key={school._id + "-" + (teacher?._id || invite?.id)}
                >
                  <div className="faculty-name flex items-center">
                    <div className="rounded-full shrink-0 size-9 flex items-center justify-center bg-brand-blue/10 text-text-brand font-semibold">
                      {teacher ? (
                        (teacher.name || row.email)
                          .split(" ")
                          .slice(0, 2)
                          .map((v) => v[0])
                          .join("")
                          .toUpperCase()
                      ) : (
                        <Mail size={16} />
                      )}
                    </div>
                    <div className="min-w-0">
                      <strong className="font-semibold">
                        {teacher?.name || row.email}
                      </strong>
                      {teacher && row.email !== teacher.name && (
                        <p className="text-xs text-text-secondary mt-0.5">
                          {row.email}
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    className="text-left text-text-brand hover:underline"
                    onClick={() => setFilter(school._id)}
                  >
                    {school.name}
                  </button>
                  <div className="faculty-status">
                    <Status status={row.status} />
                  </div>
                  <div className="flex-1 space-y-1 text-sm">
                    {targets.map((b) => (
                      <button
                        key={b.name}
                        disabled={locked}
                        className="flex items-center gap-1.5 hover:underline text-text-brand"
                        onClick={() =>
                          open({ kind: "seats", school, teacher: b.teacher })
                        }
                      >
                        <Ticket size={15} />
                        {b.historyOnly
                          ? b.name + " history"
                          : b.available + " " + b.name.toLowerCase()}
                      </button>
                    ))}
                    {!targets.length && (
                      <span className={small}>
                        {teacher?.suspended
                          ? "Paused"
                          : school.fundingMode === "student"
                            ? "Student paid"
                            : "Upon acceptance"}
                      </span>
                    )}
                  </div>
                  <button
                    className="btn-outline text-sm px-[.7rem] py-1.5"
                    disabled={locked}
                    aria-label={"Manage " + row.email + " at " + school.name}
                    onClick={() => open({ kind: "manage", row })}
                  >
                    Manage
                    <ChevronRight size={15} />
                  </button>
                </div>
              );
            })}
          </>
        )}
      </section>
      {dialog && (
        <Modal
          key={dialog.kind}
          busy={busy}
          title={formTitle()}
          close={() => open()}
        >
          {content()}
          {error && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {error}
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}
