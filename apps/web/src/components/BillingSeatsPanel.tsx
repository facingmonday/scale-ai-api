import React, { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import licensingService from "@/services/licensing";
import type { BillingSummary, OrgSeatReservation } from "@/types/licensing";

const PLAN_LABELS: Record<string, string> = {
  org_seats: "Organization Seats",
  student_class_pass: "Student Seat",
};

function getReserveErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "response" in error) {
    const data = (
      error as {
        response?: { data?: { error?: string; code?: string } };
      }
    ).response?.data;
    if (data?.code === "ALREADY_RESERVED") {
      return "This email already has an active reservation.";
    }
    if (data?.code === "NO_SEATS_AVAILABLE") {
      return "No seats available to reserve.";
    }
    if (data?.error) return data.error;
  }
  return "Failed to reserve seat.";
}

const BillingSeatsPanel: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [summary, setSummary] = useState<BillingSummary | null>(null);
  const seatPools = summary?.seatPools ?? [];
  const latestLoad = useRef(0);
  const [reservations, setReservations] = useState<OrgSeatReservation[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPurchasing, setIsPurchasing] = useState(false);
  const [purchaseQuantity, setPurchaseQuantity] = useState(10);
  const [checkoutMessage, setCheckoutMessage] = useState<string | null>(() =>
    searchParams.get("checkout") === "success" && searchParams.has("session_id")
      ? "Checking payment. Seats will appear after confirmation."
      : null,
  );
  const [reserveEmail, setReserveEmail] = useState("");
  const [isReserving, setIsReserving] = useState(false);
  const [reserveError, setReserveError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const load = async () => {
    // A pre-payment request can finish after the receipt-triggered refresh.
    const request = ++latestLoad.current;
    try {
      const [summaryData, reservationsData] = await Promise.all([
        licensingService.getSummary(),
        licensingService.getSeatReservations(),
      ]);
      if (request !== latestLoad.current) return;
      setError(null);
      setSummary(summaryData);
      setReservations(reservationsData);
    } catch (e) {
      if (request !== latestLoad.current) return;
      console.error("Failed to load billing summary:", e);
      setError("Failed to load billing and seat information.");
    } finally {
      if (request === latestLoad.current) setIsLoading(false);
    }
  };

  useEffect(() => {
    let current = true;
    void Promise.resolve().then(() => {
      if (current) return load();
    });
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    const id = searchParams.get("session_id");
    if (searchParams.get("checkout") !== "success" || !id) return;
    let cancelled = false;
    let timer: number | undefined;
    let attempts = 0;

    const check = async () => {
      const status = await licensingService
        .getOrgCheckoutStatus(id)
        .catch(() => "pending");
      if (cancelled) return;
      if (status === "pending") {
        if (++attempts < 20) timer = window.setTimeout(check, 3000);
        else
          setCheckoutMessage(
            "Waiting for payment confirmation. Refresh this page later to check before purchasing again.",
          );
        return;
      }
      if (status === "completed") {
        setCheckoutMessage(
          "Payment received. Prepaid seats have been updated.",
        );
        void load();
      } else {
        setCheckoutMessage(null);
        setCheckoutError(
          "Payment did not complete. No seats were added. Please try again.",
        );
      }
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("checkout");
          next.delete("session_id");
          return next;
        },
        { replace: true },
      );
    };
    void check();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchParams, setSearchParams]);

  const purchaseSeats = async () => {
    if (purchaseQuantity <= 0 || isPurchasing) return;
    setIsPurchasing(true);
    setError(null);
    try {
      const checkout =
        await licensingService.createOrgCheckout(purchaseQuantity);
      window.location.href = checkout.checkoutUrl;
    } catch (e) {
      console.error("Failed to start org checkout:", e);
      setError("Unable to start seat purchase checkout.");
      setIsPurchasing(false);
    }
  };

  const orgSummary = summary?.orgSeatSummary;
  const totalOrgSeats =
    orgSummary?.totalSeats ??
    seatPools.reduce((sum, pool) => sum + (pool.totalSeats ?? 0), 0);
  const claimedOrgSeats =
    orgSummary?.usedSeats ??
    seatPools.reduce((sum, pool) => sum + (pool.usedSeats || 0), 0);
  const reservedUnclaimed = orgSummary?.reservedUnclaimed ?? 0;
  const floatingAvailable =
    orgSummary?.floatingAvailable ??
    orgSummary?.remainingSeats ??
    Math.max(totalOrgSeats - claimedOrgSeats - reservedUnclaimed, 0);
  const stripePaidSeats = summary?.stripePaidSeats ?? 0;
  const activeEnrollments =
    summary?.classroomUsage?.reduce(
      (total, classroom) => total + classroom.claimedSeats,
      0,
    ) ?? 0;
  const orgSeatsPercent =
    totalOrgSeats > 0
      ? Math.min((claimedOrgSeats / totalOrgSeats) * 100, 100)
      : 0;

  const canReserve = useMemo(
    () => totalOrgSeats > 0 && floatingAvailable > 0,
    [totalOrgSeats, floatingAvailable],
  );

  const handleReserve = async () => {
    const email = reserveEmail.trim();
    if (!email.includes("@") || isReserving) return;

    setIsReserving(true);
    setReserveError(null);
    try {
      await licensingService.createSeatReservation(email);
      setReserveEmail("");
      await load();
    } catch (e) {
      console.error("Failed to reserve seat:", e);
      setReserveError(getReserveErrorMessage(e));
    } finally {
      setIsReserving(false);
    }
  };

  const handleRevoke = async (id: string) => {
    if (revokingId) return;
    setRevokingId(id);
    setReserveError(null);
    try {
      await licensingService.revokeSeatReservation(id);
      await load();
    } catch (e) {
      console.error("Failed to revoke reservation:", e);
      setReserveError("Failed to revoke reservation.");
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="heading-xl font-bold text-text-primary tracking-tight">
          Billing & Seats{" "}
          {summary?.billingTeacherName && " · " + summary.billingTeacherName}
        </h1>
        <p className="text-text-muted mt-1 text-sm md:text-base">
          {summary?.fundingMode === "student"
            ? "Students buy their own class passes. No prepaid seats are used for these classrooms."
            : summary?.fundingMode === "professor"
              ? "This professor balance covers classes owned by the professor. Co-taught classes draw from the owner’s seats. Students pay when none are available."
              : "All approved teachers can purchase and reserve shared school seats. Students pay when none are available."}
        </p>
      </div>

      {summary?.poolModes &&
        summary.poolModes.length > 1 &&
        !window.sessionStorage?.getItem("scaleSchool") && (
          <nav className="flex flex-wrap gap-2">
            {summary.poolModes.map((mode) => (
              <a
                key={mode}
                className={
                  summary.fundingMode === mode ? "btn-blue" : "btn-outline"
                }
                href={"/settings?pool=" + mode}
              >
                {mode === "shared"
                  ? "Shared seats"
                  : mode === "professor"
                    ? "My professor balance"
                    : "Student payments"}
              </a>
            ))}
          </nav>
        )}
      {checkoutMessage && (
        <div
          role="status"
          className="p-4 border border-ui-border rounded-lg text-sm"
        >
          {checkoutMessage}
        </div>
      )}

      {(checkoutError || error) && (
        <div className="p-4 bg-red-500/10 border border-red-500/20 text-red-400 rounded-lg text-sm">
          {checkoutError || error}
        </div>
      )}

      {summary && summary.fundingMode !== "student" && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="card bg-ui-surface border border-ui-border rounded-xl p-5 shadow-sm space-y-4">
              <div>
                <p className="text-text-muted text-xs font-semibold uppercase tracking-wider">
                  {summary.fundingMode === "professor"
                    ? "Professor seats"
                    : "Organization Seats"}
                </p>
                <p className="text-3xl font-bold text-text-primary mt-1">
                  {isLoading ? "..." : `${claimedOrgSeats} / ${totalOrgSeats}`}
                </p>
              </div>
              <div className="w-full bg-ui-border rounded-full h-2 overflow-hidden">
                <div
                  className="bg-brand-teal h-full transition-all duration-500 rounded-full"
                  style={{ width: `${orgSeatsPercent}%` }}
                />
              </div>
              <p className="text-xs text-text-muted">
                {isLoading
                  ? "..."
                  : `${reservedUnclaimed} reserved · ${floatingAvailable} floating · ${claimedOrgSeats} used`}
              </p>
            </div>

            <div className="card bg-ui-surface border border-ui-border rounded-xl p-5 shadow-sm flex flex-col justify-between">
              <div>
                <p className="text-text-muted text-xs font-semibold uppercase tracking-wider">
                  Student-Paid Seats
                </p>
                <p className="text-3xl font-bold text-text-primary mt-1">
                  {isLoading ? "..." : stripePaidSeats}
                </p>
              </div>
              <p className="text-xs text-text-muted mt-4">
                Includes active and held student passes.
              </p>
            </div>

            <div className="card bg-ui-surface border border-ui-border rounded-xl p-5 shadow-sm flex flex-col justify-between">
              <div>
                <p className="text-text-muted text-xs font-semibold uppercase tracking-wider">
                  Total Active Enrollments
                </p>
                <p className="text-3xl font-bold text-text-primary mt-1">
                  {isLoading ? "..." : activeEnrollments}
                </p>
              </div>
              <p className="text-xs text-text-muted mt-4">
                Combined active seat claims across all classrooms.
              </p>
            </div>
          </div>

          <div className="card bg-ui-surface border border-ui-border rounded-xl p-6 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
              <div>
                <h3 className="text-lg font-bold text-text-primary">
                  Purchase Seats
                </h3>
                <p className="text-text-muted text-xs md:text-sm mt-0.5">
                  Buy prepaid seats through Stripe checkout.
                </p>
              </div>
              <div className="flex items-end gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-text-muted">Quantity</span>
                  <input
                    type="number"
                    min={1}
                    className="input w-24"
                    value={purchaseQuantity}
                    onChange={(e) =>
                      setPurchaseQuantity(
                        Math.max(Number(e.target.value) || 1, 1),
                      )
                    }
                    disabled={isPurchasing}
                  />
                </label>
                <button
                  className="btn-teal bg-brand-teal text-white hover:bg-brand-teal/90 px-4 py-2 rounded-lg text-sm transition-all"
                  disabled={isPurchasing}
                  onClick={() => void purchaseSeats()}
                >
                  {isPurchasing ? "Redirecting..." : "Purchase Seats"}
                </button>
              </div>
            </div>

            {seatPools.length === 0 ? (
              <p className="text-text-muted text-sm py-4">
                No seats yet. Purchase seats to get started.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="text-left text-text-muted border-b border-ui-border font-medium">
                      <th className="pb-3 pr-4">Plan</th>
                      <th className="pb-3 px-4">Status</th>
                      <th className="pb-3 px-4">Used Seats</th>
                      <th className="pb-3 pl-4 text-right">Remaining</th>
                    </tr>
                  </thead>
                  <tbody>
                    {seatPools.map((pool) => (
                      <tr
                        key={pool._id}
                        className="border-b border-ui-border/60 hover:bg-ui-border/10 transition-colors"
                      >
                        <td className="py-3.5 pr-4 font-semibold text-text-primary">
                          {summary.fundingMode === "professor"
                            ? "Professor seats"
                            : PLAN_LABELS[pool.planKey] || pool.planKey}
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold uppercase tracking-wider ${
                              pool.status === "active" ||
                              pool.status === "manual"
                                ? "bg-green-500/10 text-green-400"
                                : "bg-red-500/10 text-red-400"
                            }`}
                          >
                            {pool.status}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-text-secondary font-mono">
                          {pool.usedSeats} / {pool.totalSeats ?? 0}
                        </td>
                        <td className="py-3.5 pl-4 text-right font-semibold text-text-primary font-mono">
                          {pool.status === "active" || pool.status === "manual"
                            ? floatingAvailable
                            : 0}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card bg-ui-surface border border-ui-border rounded-xl p-6 shadow-sm space-y-4">
            <div>
              <h3 className="text-lg font-bold text-text-primary">
                Reserve Seats
              </h3>
              <p className="text-text-muted text-xs md:text-sm mt-0.5">
                Reserve one prepaid seat for a student’s next eligible classroom
                enrollment.
              </p>
            </div>

            {reserveError && (
              <p className="text-red-400 text-sm">{reserveError}</p>
            )}

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="email"
                className="input flex-1"
                placeholder="student@example.edu"
                value={reserveEmail}
                onChange={(e) => setReserveEmail(e.target.value)}
                disabled={isReserving || !canReserve}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && canReserve && !isReserving) {
                    void handleReserve();
                  }
                }}
              />
              <button
                type="button"
                className="btn-teal shrink-0"
                disabled={
                  isReserving ||
                  !canReserve ||
                  !reserveEmail.trim().includes("@")
                }
                onClick={() => void handleReserve()}
              >
                {isReserving ? "Reserving..." : "Reserve seat"}
              </button>
            </div>

            {!isLoading && totalOrgSeats === 0 && (
              <p className="text-text-muted text-sm">
                Purchase seats before reserving by email.
              </p>
            )}

            {!isLoading && totalOrgSeats > 0 && floatingAvailable === 0 && (
              <p className="text-text-muted text-sm">
                No floating seats available to reserve. Revoke an unclaimed
                reservation or purchase more seats.
              </p>
            )}

            {reservations.length > 0 && (
              <div className="overflow-x-auto border-t border-ui-border pt-4">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-text-muted border-b border-ui-border">
                      <th className="py-2 pr-4">Email</th>
                      <th className="py-2 px-4">Status</th>
                      <th className="py-2 px-4">Claimed</th>
                      <th className="py-2 pl-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reservations.map((reservation) => (
                      <tr
                        key={reservation._id}
                        className="border-b border-ui-border/60"
                      >
                        <td className="py-2.5 pr-4">{reservation.email}</td>
                        <td className="py-2.5 px-4 capitalize">
                          {reservation.status}
                        </td>
                        <td className="py-2.5 px-4 text-text-muted">
                          {reservation.claimedAt
                            ? new Date(
                                reservation.claimedAt,
                              ).toLocaleDateString()
                            : "—"}
                        </td>
                        <td className="py-2.5 pl-4 text-right">
                          {reservation.status === "reserved" ? (
                            <button
                              type="button"
                              className="btn-outline text-xs py-1 px-2"
                              disabled={revokingId === reservation._id}
                              onClick={() => void handleRevoke(reservation._id)}
                            >
                              {revokingId === reservation._id
                                ? "Revoking..."
                                : "Revoke"}
                            </button>
                          ) : (
                            <span className="text-text-muted text-xs">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default BillingSeatsPanel;
