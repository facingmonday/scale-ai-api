const { randomUUID } = require("node:crypto");
const Record = require("./stripeCheckoutRecord.model");
const Claim = require("./seatClaim.model");
const Roster = require("./rosterSeat.model");
const Member = require("../members/member.model");
const Classroom = require("../classroom/classroom.model");
const Organization = require("../organizations/organization.model");
const Enrollment = require("../enrollment/enrollment.model");
const { isTeacherMembership } = require("../organizations/teacherAccess");
const { closed } = require("../classroom/lifecycle");
const windowPolicy = require("./enrollmentWindow");
const stripe = require("../stripe/stripe.service");

const later = (ms) => new Date(Date.now() + ms);
const conflict = (message) =>
  Object.assign(new Error(message), { statusCode: 409 });
const workspace = () =>
  process.env.SCALE_WORKSPACE_ID
    ? { "metadata.scaleWorkspace": process.env.SCALE_WORKSPACE_ID }
    : {};

// Reserve one checkout per buyer and classroom. A retry after a lost response
// reuses the Stripe session, including across different API replicas.
async function begin({
  organization,
  member,
  classroom,
  rosterSeatId,
  customerEmail,
}) {
  await Record.init();
  const purchaseKey = [
    organization.id || organization._id,
    classroom._id,
    member._id,
  ].join(":");
  const metadata = {
    ...(process.env.SCALE_WORKSPACE_ID && {
      scaleWorkspace: process.env.SCALE_WORKSPACE_ID,
    }),
    clerkOrganizationId: organization.clerkOrganizationId,
    ...(rosterSeatId && { rosterSeatId: String(rosterSeatId) }),
    checkoutStartedAt: new Date().toISOString(),
  };
  let record;
  try {
    record = await Record.findOneAndUpdate(
      { purchaseKey },
      {
        $setOnInsert: {
          stripeSessionId: "creating_" + randomUUID(),
          organization: organization._id,
          purchaserUserId: member._id,
          classroomId: classroom._id,
          type: "student_seat",
          metadata,
          status: "pending",
          enrollmentState: "waiting",
          createdBy: "student_checkout",
          updatedBy: "student_checkout",
          nextCheckAt: later(900000),
        },
      },
      { upsert: true, new: true },
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    record = await Record.findOne({ purchaseKey });
    if (!record) throw error;
  }
  if (
    String(record.metadata?.rosterSeatId || "") !== String(rosterSeatId || "")
  )
    throw conflict("Another checkout already exists for this classroom.");
  if (!record.stripeSessionId.startsWith("creating_")) {
    const prior = await stripe
      .getStripeClient()
      .checkout.sessions.retrieve(record.stripeSessionId);
    if (prior.status === "open" && prior.url) return prior;
    if (prior.status !== "expired")
      throw conflict(
        "Your payment is being confirmed. Check your classrooms shortly.",
      );
    if (!(await expire(record)).matchedCount)
      throw conflict("Checkout changed. Check your classrooms.");
    return begin({
      organization,
      member,
      classroom,
      rosterSeatId,
      customerEmail,
    });
  }
  const session = await stripe.createStudentSeatCheckoutSession({
    organization,
    member,
    classroom,
    rosterSeatId,
    customerEmail,
    checkoutStartedAt: record.metadata.checkoutStartedAt,
    idempotencyKey: record.stripeSessionId,
  });
  const saved = await Record.findOneAndUpdate(
    {
      _id: record._id,
      purchaseKey,
      status: "pending",
      stripeSessionId: { $in: [record.stripeSessionId, session.id] },
    },
    { $set: { stripeSessionId: session.id, nextCheckAt: later(60000) } },
    { new: true },
  );
  if (!saved)
    throw conflict("Checkout changed. Reopen your classroom invitation.");
  return session;
}

async function expire(record) {
  return Record.updateOne(
    {
      _id: record._id,
      status: "pending",
      stripeSessionId: record.stripeSessionId,
    },
    {
      $set: { status: "failed", processedAt: new Date() },
      $unset: { purchaseKey: 1, nextCheckAt: 1, enrollmentLease: 1 },
    },
  );
}

function unavailable(room) {
  return (
    !room || !room.isActive || room.joinPolicy === "closed" || closed(room)
  );
}
function forbidden(membership, org) {
  return (
    membership &&
    (membership.teacher ||
      membership.role !== "org:member" ||
      membership.publicMetadata?.isActive === false ||
      isTeacherMembership(membership, org))
  );
}

// A payment can only complete its own seat. Never take another prepaid seat,
// restore a removal, or upgrade/downgrade an existing membership on replay.
async function enroll(record) {
  const scope = {
    classroomId: record.classroomId,
    organization: record.organization,
    userId: record.purchaserUserId,
  };
  const [school, room, member, claim, prior] = await Promise.all([
    Organization.findOne({
      _id: scope.organization,
      ...Organization.workspaceFilter(),
    }),
    Classroom.findOne({
      _id: scope.classroomId,
      organization: scope.organization,
    }),
    Member.findById(scope.userId),
    Claim.findOne({ ...scope, _id: record._id, source: "stripe_student" }),
    Enrollment.findOne({
      classroomId: scope.classroomId,
      userId: scope.userId,
    }).sort({ isRemoved: 1 }),
  ]);
  if (
    !school ||
    !member ||
    !claim ||
    claim.status !== "active" ||
    unavailable(room) ||
    (prior &&
      (prior.isRemoved ||
        prior.role !== "member" ||
        String(prior.organization) !== String(scope.organization)))
  )
    return "blocked";
  const org = school.clerkOrganizationId;
  if (
    record.metadata?.clerkOrganizationId &&
    record.metadata.clerkOrganizationId !== org
  )
    return "blocked";
  let roster;
  if (claim.rosterSeatId) {
    roster = await Roster.findOne({
      _id: claim.rosterSeatId,
      organization: scope.organization,
      classroomId: scope.classroomId,
      status: "claimed",
      claimedBy: member._id,
    });
    if (
      !roster ||
      (record.metadata?.rosterSeatId &&
        String(roster._id) !== String(record.metadata.rosterSeatId))
    )
      return "blocked";
  } else if (
    record.metadata?.rosterSeatId ||
    room.allowAnonymousJoin === false ||
    room.joinPolicy === "roster_only"
  )
    return "blocked";
  if (forbidden(member.getOrganizationMembership(school), org))
    return "blocked";
  const clerkId = member.clerkUserId;
  const membership = await Member.getOrCreateClerkOrgMembership(org, clerkId);
  if (!membership || forbidden(membership, org)) return "blocked";
  await Member.syncOrgMembership(member, school, membership);
  // Recheck after the network request. A concurrent removal also changes the
  // claim, so take a write lock on it in the enrollment transaction.
  return Record.db.transaction(async (session) => {
    const current = await Classroom.findOne({
      _id: room._id,
      organization: scope.organization,
    }).session(session);
    if (unavailable(current)) return "blocked";
    const locked = await Claim.findOneAndUpdate(
      { ...scope, _id: claim._id, status: "active" },
      { $set: { updatedBy: "paid_enrollment" } },
      { session },
    );
    if (!locked) return "blocked";
    if (
      roster &&
      !(await Roster.exists({
        _id: roster._id,
        claimedBy: member._id,
        status: "claimed",
        classroomId: room._id,
      }).session(session))
    )
      return "blocked";
    if (
      !roster &&
      (current.allowAnonymousJoin === false ||
        current.joinPolicy === "roster_only")
    )
      return "blocked";
    const existing = await Enrollment.findOne({
      classroomId: scope.classroomId,
      userId: scope.userId,
    })
      .sort({ isRemoved: 1 })
      .session(session);
    if (existing)
      return existing.role === "member" &&
        !existing.isRemoved &&
        String(existing.organization) === String(scope.organization)
        ? "enrolled"
        : "blocked";
    await Enrollment.create(
      [
        {
          ...scope,
          role: "member",
          studentId: roster?.studentId,
          lmsUsername: roster?.lmsUsername,
          createdBy: clerkId,
          updatedBy: clerkId,
        },
      ],
      { session },
    );
    return "enrolled";
  });
}

async function finalize(id) {
  const record = await Record.findOneAndUpdate(
    {
      _id: id,
      ...workspace(),
      status: "completed",
      type: "student_seat",
      enrollmentState: "pending",
      $or: [{ enrollmentLease: null }, { nextCheckAt: { $lte: new Date() } }],
    },
    {
      $set: { enrollmentLease: randomUUID(), nextCheckAt: later(120000) },
      $inc: { enrollmentAttempts: 1 },
    },
    { new: true },
  );
  if (!record) return Record.findById(id);
  const guard = { _id: id, enrollmentLease: record.enrollmentLease };
  try {
    const enrollmentState = await enroll(record);
    return await Record.findOneAndUpdate(
      guard,
      {
        $set: { enrollmentState },
        $unset: { nextCheckAt: 1, enrollmentLease: 1 },
      },
      { new: true },
    );
  } catch (error) {
    console.warn("Retrying paid enrollment", String(id), error.name);
    await Record.updateOne(guard, {
      $set: {
        nextCheckAt: later(Math.min(300000, 3000 * record.enrollmentAttempts)),
      },
      $unset: { enrollmentLease: 1 },
    });
    return record;
  }
}

// A session lookup does not establish when a delayed payment settled. Only
// Stripe events settle deadline-sensitive cases once their window has passed.
async function reconcile(session, recoverEvents = false) {
  const meta = session.metadata;
  const room = await Classroom.findOne({
    _id: meta.classroomId,
    organization: meta.organizationId,
  }).select("+closureHistory");
  if (!room) return;
  if (
    (room.enrollmentEndsAt &&
      Date.now() > +room.enrollmentEndsAt + windowPolicy.graceMs) ||
    room.closureHistory?.some(
      (period) => +period.reopenedAt >= Date.parse(meta.checkoutStartedAt),
    )
  ) {
    // Only the background worker pages through Stripe. A browser polling its
    // receipt must not trigger repeated account-wide event scans.
    if (!recoverEvents || !session.created) return;
    const types = [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
    ];
    const events = stripe
      .getStripeClient()
      .events.list({ types, created: { gte: session.created }, limit: 100 });
    for await (const event of events) {
      const checkout = event.data.object;
      if (
        checkout.id === session.id &&
        checkout.payment_status === "paid" &&
        event.created &&
        types.includes(event.type)
      ) {
        return (
          await require("../stripe/stripe.webhook.service").handleStripeWebhookEvent(
            event,
          )
        ).record;
      }
    }
    return;
  }
  return (
    await require("../stripe/stripe.webhook.service").processCheckoutSessionCompleted(
      session,
    )
  ).record;
}

async function next() {
  const record = await Record.findOne({
    type: "student_seat",
    ...workspace(),
    nextCheckAt: { $lte: new Date() },
  }).sort({ nextCheckAt: 1 });
  if (!record) return false;
  if (record.status === "completed") {
    await finalize(record._id);
    return true;
  }
  const lease = await Record.findOneAndUpdate(
    {
      _id: record._id,
      status: { $in: ["pending", "processing"] },
      nextCheckAt: { $lte: new Date() },
    },
    { $set: { nextCheckAt: later(120000) } },
    { new: true },
  );
  if (!lease) return false;
  if (lease.stripeSessionId.startsWith("creating_")) {
    await expire(lease);
    return true;
  }
  const session = await stripe
    .getStripeClient()
    .checkout.sessions.retrieve(lease.stripeSessionId);
  if (session.status === "expired") {
    await expire(lease);
    return true;
  }
  if (session.payment_status === "paid") await reconcile(session, true);
  return true;
}

function start(ensureDbConnected) {
  async function tick() {
    let busy = false;
    try {
      await ensureDbConnected();
      busy = await next();
    } catch (error) {
      console.warn("Payment recovery deferred", error.name);
    }
    setTimeout(tick, busy ? 100 : 3000).unref();
  }
  void tick();
}
module.exports = { begin, finalize, reconcile, next, start };
