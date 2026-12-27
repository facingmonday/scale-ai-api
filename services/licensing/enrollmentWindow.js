const { closed, missed } = require("../classroom/lifecycle");
const { makeLicensingError: error } = require("./licensing.errors");
const graceMs = 15 * 60 * 1000;

function expired(room, now = new Date()) {
  return !!room.enrollmentEndsAt && now >= new Date(room.enrollmentEndsAt);
}
function timelyPayment(room, started, paid) {
  const end = +new Date(room.enrollmentEndsAt);
  return (
    !!started &&
    !!paid &&
    +new Date(started) < end &&
    +new Date(paid) <= end + graceMs
  );
}
function requireOpen(room, now = new Date()) {
  if (closed(room, now) || room.isActive === false)
    throw error("This classroom is closed.", 403, "CLASSROOM_CLOSED");
}
function full() {
  return error(
    "Enrollment has ended for this classroom.",
    403,
    "ENROLLMENT_ENDED",
  );
}
async function reservation(room, email) {
  if (!email) return null;
  const seat = await require("./rosterSeat.model").findReservableForEmail(
    room._id,
    email,
    room.organization,
  );
  return seat &&
    (!room.enrollmentEndsAt || seat.createdDate < room.enrollmentEndsAt)
    ? seat
    : null;
}

// Student IDs can establish roster eligibility before the deadline. Only
// the account email can unlock a prepaid email reservation or a late join.
async function joinReservation(room, email, studentId) {
  const byEmail = await reservation(room, email);
  if (
    byEmail ||
    expired(room) ||
    typeof studentId !== "string" ||
    !studentId.trim()
  )
    return byEmail;
  return require("./rosterSeat.model").findOne({
    classroomId: room._id,
    organization: room.organization,
    studentId: studentId.trim(),
    status: "reserved",
  });
}

// The local Member record deliberately stores only a masked address. For
// staff actions and webhooks the verified Clerk request may be unavailable.
async function accountReservation(room, member, email) {
  const address =
    email ||
    member?.email ||
    (await member?.getEmailFromClerk?.({ throwOnError: true }));
  return reservation(room, address);
}

// Always use a verified account identity. A submitted student ID or invite
// token by itself cannot create an exception to the enrollment deadline.
async function check(
  room,
  member,
  {
    email,
    allowReturning = false,
    allowPayment = false,
    now = new Date(),
  } = {},
) {
  requireOpen(room, now);
  if (!expired(room, now)) return;
  if (
    allowReturning &&
    (await require("../enrollment/enrollment.model").findByClassAndUser(
      room._id,
      member._id,
    ))
  )
    return;
  const Claim = require("./seatClaim.model");
  if (allowPayment) {
    const claim = await Claim.findActiveClaim(room._id, member._id);
    const data = claim?.metadata;
    if (
      String(data?.paidClassroomId) === String(room._id) &&
      timelyPayment(room, data?.startedAt, data?.paidAt)
    )
      return;
  }
  if (await accountReservation(room, member, email)) return;
  throw full();
}

async function paymentAllowed(room, member, startedAt, paidAt) {
  if (missed(room, paidAt) || room.isActive === false) return false;
  if (!expired(room) || timelyPayment(room, startedAt, paidAt)) return true;
  return !!(await accountReservation(room, member));
}

function roster(room, rows) {
  requireOpen(room);
  if (expired(room) && rows.some((row) => !row.problem && !row.seatId))
    throw full();
}
module.exports = {
  expired,
  check,
  roster,
  reservation,
  joinReservation,
  requireOpen,
  timelyPayment,
  paymentAllowed,
  graceMs,
};
