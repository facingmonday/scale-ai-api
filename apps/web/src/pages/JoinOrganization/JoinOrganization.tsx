import { useEffect, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import organizations from "@/services/organizations";

type School = {
  id: string;
  name: string;
  classrooms?: { id: string; name: string }[];
};

export default function JoinOrganization() {
  const { switchOrganization, logout, platformAdmin, platformMfaRequired } =
    useAuth();
  const [schools, setSchools] = useState<School[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    organizations
      .getAll()
      .then((response) => setSchools(response.data))
      .catch(() =>
        setError("Could not load your schools. Refresh to try again."),
      );
  }, []);
  async function open(school: School, classroomId?: string) {
    try {
      await switchOrganization(school.id);
      window.location.assign(classroomId ? "/classrooms/" + classroomId : "/");
    } catch {
      setError("Unable to open this school.");
    }
  }
  return (
    <main className="max-w-lg mx-auto py-16 px-5 text-text-primary space-y-5">
      <h1 className="heading-xl">My schools</h1>
      {!schools && !error && <p>Loading schools…</p>}
      {schools?.map((school) => (
        <section
          className="card border border-ui-border rounded-xl overflow-hidden"
          key={school.id}
        >
          <button
            className="text-left w-full p-5 font-semibold hover:bg-ui-muted"
            onClick={() => open(school)}
          >
            {school.name} →
          </button>
          {school.classrooms?.map((room) => (
            <button
              key={room.id}
              className="block w-full text-left px-5 py-3 border-t border-ui-border hover:bg-ui-muted"
              onClick={() => open(school, room.id)}
            >
              {room.name}
            </button>
          ))}
        </section>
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
