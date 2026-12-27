import { useEffect, useState } from "react";
import {
  requestMessage,
  schoolRequest,
  type Teacher,
} from "@/services/platform";

interface Grant {
  _id: string;
  quantity: number;
  referenceId: string;
  createdDate: string;
  reversedAt?: string;
}
interface History {
  balance: {
    totalSeats: number;
    floatingAvailable: number;
    reservedUnclaimed: number;
    usedSeats: number;
  };
  history: Grant[];
}

export default function TeacherSeats({
  school,
  teacher,
  canGrant,
  submit,
  busy,
  finish,
}: {
  school: { _id: string; name: string };
  teacher?: Teacher;
  canGrant: boolean;
  submit: (task: () => Promise<void>) => Promise<void>;
  busy: boolean;
  finish: (message: string) => void;
}) {
  const path = "/platform/organizations/" + school._id + "/credits";
  const query = teacher ? "?teacherId=" + teacher._id : "";
  const recipient = teacher
    ? teacher.name + " · " + school.name
    : school.name + " · Shared seats";
  const [data, setData] = useState<History>();
  const [failure, setFailure] = useState("");
  const [revision, reload] = useState(0);
  const [quantity, setQuantity] = useState("");
  // Keep the same reference on retry, including if the first response was lost.
  const [reference, setReference] = useState(
    () => crypto.randomUUID() as string,
  );
  const [confirmation, setConfirmation] = useState<"grant" | Grant>();
  useEffect(() => {
    let active = true;
    schoolRequest<History>(path + query)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((error) => {
        if (active) setFailure(requestMessage(error));
      });
    return () => {
      active = false;
    };
  }, [path, query, revision]);
  if (failure)
    return (
      <div role="alert">
        {failure}{" "}
        <button
          className="underline"
          onClick={() => {
            setFailure("");
            reload((n) => n + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  if (!data) return <p role="status">Loading balance…</p>;
  const { balance, history } = data;
  const credit = confirmation === "grant";
  const count =
    confirmation && !credit ? confirmation.quantity : Number(quantity);
  const available = balance.floatingAvailable;
  async function save() {
    if (!confirmation) return;
    if (confirmation === "grant") {
      const result = await schoolRequest<{ duplicate: boolean }>(path, "POST", {
        quantity: count,
        referenceId: reference.trim(),
        teacherId: teacher?._id,
      });
      finish(
        result.duplicate
          ? "This grant was already applied. No extra seats were added."
          : "Granted " + count + " complimentary seats to " + recipient + ".",
      );
    } else {
      const result = await schoolRequest<{ duplicate: boolean }>(
        path + "/" + confirmation._id,
        "DELETE",
      );
      finish(
        result.duplicate
          ? "This grant was already reversed."
          : "Reversed the grant of " + count + " seats for " + recipient + ".",
      );
    }
  }
  return (
    <>
      <div className="space-y-1">
        <h3 className="font-semibold break-words">{recipient}</h3>
        <p className="text-sm text-text-secondary">
          {teacher
            ? "Only classrooms funded by this professor can use these seats."
            : "All teachers using this institution’s shared balance can use these seats."}
        </p>
      </div>
      <div className="flex bg-ui-bg rounded-lg divide-x divide-ui-border py-3">
        {Object.entries({
          Available: available,
          Reserved: balance.reservedUnclaimed,
          Used: balance.usedSeats,
          Total: balance.totalSeats,
        }).map(([label, n]) => (
          <div className="flex-1 text-center" key={label}>
            <strong className="text-xl block">{n}</strong>
            <span className="text-xs text-text-secondary">{label}</span>
          </div>
        ))}
      </div>
      {confirmation ? (
        <div className="space-y-4">
          <p className="font-medium">
            {credit ? "Add " : "Remove "}
            {count} complimentary {count === 1 ? "seat" : "seats"}?
          </p>
          <p className="text-sm text-text-secondary break-all">
            Reference · {credit ? reference : confirmation.referenceId}
          </p>
          <p className="text-sm">
            Available seats would change from {available} to{" "}
            {available + (credit ? count : -count)}.{" "}
            {credit
              ? "No payment will be collected."
              : "The original grant will remain in the history."}
          </p>
          <div className="flex justify-end gap-2">
            <button
              disabled={busy}
              className="btn-outline"
              onClick={() => setConfirmation(undefined)}
            >
              Back
            </button>
            <button
              disabled={busy}
              className="btn-blue"
              onClick={() => submit(save)}
            >
              {busy ? "Saving…" : credit ? "Confirm grant" : "Confirm reversal"}
            </button>
          </div>
        </div>
      ) : (
        <>
          {canGrant ? (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                setConfirmation("grant");
              }}
            >
              <label className="block text-sm font-medium">
                Complimentary seats
                <input
                  className="input w-full mt-1 block"
                  placeholder="Number of seats"
                  type="number"
                  required
                  min={1}
                  step={1}
                  max={Number.MAX_SAFE_INTEGER - balance.totalSeats}
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </label>
              <label className="block text-sm font-medium">
                Grant reference
                <input
                  className="input text-sm w-full mt-1 block"
                  required
                  maxLength={100}
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                />
              </label>
              <p className="text-sm text-text-secondary">
                Use this generated reference or enter a unique one for the
                school. Reuse it if you need to retry.
              </p>
              <button
                className="btn-blue w-full"
                disabled={!reference.trim() || busy}
              >
                Review grant
              </button>
            </form>
          ) : (
            <p className="text-sm text-text-secondary">
              New grants require an active funding policy and, for professor
              balances, a teacher with active access.
            </p>
          )}
          <section className="border-t border-ui-border pt-4">
            <h3 className="font-semibold">Grant history</h3>
            {!history.length && (
              <p className="text-sm text-text-secondary mt-2">
                No complimentary grants from the portal yet.
              </p>
            )}
            {history.map((g) => (
              <div key={g._id} className="flex items-center gap-3 py-3 text-sm">
                <div className="flex-1 min-w-0">
                  <strong>{g.quantity} seats</strong> ·{" "}
                  {new Date(g.createdDate).toLocaleDateString()}
                  <p className="text-xs text-text-secondary break-all">
                    {g.referenceId}
                  </p>
                </div>
                {g.reversedAt ? (
                  <span className="text-text-secondary">Reversed</span>
                ) : (
                  <button
                    className="btn-outline py-1 text-sm"
                    disabled={busy || g.quantity > available}
                    onClick={() => setConfirmation(g)}
                  >
                    Reverse
                  </button>
                )}
              </div>
            ))}
            {history.length > 0 && (
              <p className="text-xs text-text-secondary">
                Reversals require the full grant quantity to be available. Used
                and reserved seats are protected.
              </p>
            )}
          </section>
        </>
      )}
    </>
  );
}
