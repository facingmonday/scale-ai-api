import { useEffect, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import organizations from "@/services/organizations";

export default function JoinOrganization() {
  const { switchOrganization, logout, platformAdmin, platformMfaRequired } =
    useAuth();
  const [schools, setSchools] = useState<{ id: string; name: string }[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    organizations
      .getAll()
      .then((response) => setSchools(response.data))
      .catch(() =>
        setError("Could not load your schools. Refresh to try again."),
      );
  }, []);
  return (
    <main className="max-w-lg mx-auto py-16 px-5 text-text-primary space-y-5">
      <h1 className="heading-xl">My schools</h1>
      {!schools && !error && <p>Loading schools…</p>}
      {schools?.map((school) => (
        <button
          className="card text-left w-full p-5 border border-ui-border rounded-xl hover:bg-ui-muted"
          key={school.id}
          onClick={() =>
            switchOrganization(school.id)
              .then(() => window.location.assign("/"))
              .catch(() => setError("Unable to open this school."))
          }
        >
          {school.name} →
        </button>
      ))}
      {error && <p role="alert">{error}</p>}
      <p className="text-text-muted">
        To join a new class, open the classroom link from your professor. If
        you’re teaching, accept your SCALE invitation using the invited email
        address.
      </p>
      {(platformAdmin || platformMfaRequired) && (
        <a className="btn-blue" href="/platform">
          Platform administration
        </a>
      )}
      <button className="btn-outline" onClick={logout}>
        Sign out
      </button>
    </main>
  );
}
