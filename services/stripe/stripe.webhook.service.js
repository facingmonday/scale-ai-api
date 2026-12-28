const Stripe = require("stripe");
const { getStripeConfig } = require("./stripe.config");
const StripeCheckoutRecord = require("../licensing/stripeCheckoutRecord.model");
const SeatClaim = require("../licensing/seatClaim.model");
const Classroom = require("../classroom/classroom.model");
const Member = require("../members/member.model");
const { addSeats } = require("../licensing/seatCredit.service");

function verifyWebhookSignature(rawBody, signature) {
  const { secretKey, webhookSecret } = getStripeConfig();
  if (!webhookSecret) {
    throw new Error("STRIPE_WEBHOOK_SECRET is not configured");
  }
  const stripe = new Stripe(secretKey);
  return stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
}

async function processCheckoutSessionCompleted(session, paidAt = new Date()) {
  const sessionId = session.id;
  const metadata = session.metadata || {};
  if (
    process.env.SCALE_WORKSPACE_ID &&
    metadata.scaleWorkspace !== process.env.SCALE_WORKSPACE_ID
  )
    return { ignored: true };
  const type = metadata.type;
  const organizationId = metadata.organizationId;
  const purchaserUserId = metadata.purchaserUserId;
  const classroomId = metadata.classroomId;

  if (
    !sessionId ||
    !["org_seats", "student_seat"].includes(type) ||
    !organizationId
  ) {
    throw new Error("Stripe checkout session missing required metadata");
  }

  // Completed records also cover purchases made before the credit ledger existed.
  await StripeCheckoutRecord.init();
  const existing = await StripeCheckoutRecord.findOne({
    stripeSessionId: sessionId,
  });
  if (
    existing &&
    (String(existing.organization) !== String(organizationId) ||
      existing.type !== type ||
      (type === "student_seat" &&
        (String(existing.purchaserUserId) !== String(purchaserUserId) ||
          String(existing.classroomId) !== String(classroomId) ||
          String(existing.metadata?.rosterSeatId || "") !==
            String(metadata.rosterSeatId || ""))))
  ) {
    throw new Error(
      "Stripe checkout session conflicts with its recorded organization or type",
    );
  }
  if (existing?.status === "completed")
    return { duplicate: true, record: existing };

  const quantity = type === "org_seats" ? Number(metadata.quantity) : 1;
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new Error("Stripe checkout seat quantity must be a positive integer");
  }

  let record = existing;
  if (!record) {
    try {
      record = await StripeCheckoutRecord.findOneAndUpdate(
        { stripeSessionId: sessionId },
        {
          $setOnInsert: {
            stripeSessionId: sessionId,
            type,
            purchaserUserId,
            classroomId: classroomId || undefined,
            quantity,
            status: "pending",
            organization: organizationId,
            updatedBy: "stripe_webhook",
            metadata: {
              ...metadata,
              paymentStatus: session.payment_status,
            },
            createdBy: "stripe_webhook",
          },
        },
        { upsert: true, new: true },
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      record = await StripeCheckoutRecord.findOne({
        stripeSessionId: sessionId,
      });
      if (!record) throw error;
    }
  }

  if (
    String(record.organization) !== String(organizationId) ||
    record.type !== type ||
    record.quantity !== quantity
  ) {
    throw new Error(
      "Stripe checkout session conflicts with its recorded seat purchase",
    );
  }
  // Never regress a completed record to processing during a concurrent replay.
  const processingRecord = await StripeCheckoutRecord.findOneAndUpdate(
    {
      _id: record._id,
      organization: organizationId,
      status: { $ne: "completed" },
    },
    { $set: { status: "processing", updatedBy: "stripe_webhook" } },
    { new: true },
  );
  if (!processingRecord) {
    return {
      duplicate: true,
      record: await StripeCheckoutRecord.findById(record._id),
    };
  }

  let result = {};

  if (type === "org_seats") {
    const creditResult = await addSeats({
      organizationId,
      quantity,
      teacherId: metadata.teacherId || null,
      source: "stripe",
      referenceId: sessionId,
      actor: "stripe_webhook",
    });
    result = { pool: creditResult.pool, quantity, credit: creditResult.credit };
  } else if (type === "student_seat") {
    if (!classroomId || !purchaserUserId) {
      throw new Error(
        "Student seat checkout missing classroomId or purchaserUserId",
      );
    }

    const classroom = await Classroom.findOne({
      _id: classroomId,
      organization: organizationId,
    }).select("+closureHistory");
    if (!classroom) {
      throw new Error(
        `Classroom not found for student seat checkout: ${classroomId}`,
      );
    }

    const member = await Member.findById(purchaserUserId);
    if (!member) {
      throw new Error(
        `Member not found for student seat checkout: ${purchaserUserId}`,
      );
    }

    const startedAt =
      metadata.checkoutStartedAt ||
      (session.created && new Date(session.created * 1000));
    const receipt = {
      stripeSessionId: sessionId,
      paidClassroomId: classroomId,
      startedAt,
      paidAt,
    };
    const eligible =
      await require("../licensing/enrollmentWindow").paymentAllowed(
        classroom,
        member,
        startedAt,
        paidAt,
      );
    const existingClaim = await SeatClaim.findActiveClaim(
      classroomId,
      purchaserUserId,
    );
    // One new payment always buys one pass. A prior held pass belongs to
    // its original payment and stays bound to the purchased classroom.
    // The checkout record ID is stable across webhooks and browser retries.
    const claimScope = {
      _id: processingRecord._id,
      organization: organizationId,
      userId: purchaserUserId,
    };
    const rosterRequired =
      classroom.allowAnonymousJoin === false ||
      classroom.joinPolicy === "roster_only";
    const match = metadata.rosterSeatId
      ? await require("../licensing/rosterSeat.model").exists({
          _id: metadata.rosterSeatId,
          organization: organizationId,
          classroomId,
          $or: [
            { status: "reserved" },
            { status: "claimed", claimedBy: purchaserUserId },
          ],
        })
      : !rosterRequired;
    const status =
      eligible && !existingClaim && match && classroom.joinPolicy !== "closed"
        ? "active"
        : "held";
    let claim;
    try {
      claim = await SeatClaim.findOneAndUpdate(
        claimScope,
        {
          $setOnInsert: {
            classroomId,
            source: "stripe_student",
            status,
            metadata: receipt,
            createdBy: "stripe_webhook",
            updatedBy: "stripe_webhook",
          },
        },
        { upsert: true, new: true },
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      // A different payment may have claimed the same classroom first.
      claim = await SeatClaim.findOne(claimScope);
      if (!claim && status === "active") {
        // Two distinct sessions settled concurrently. Keep the second receipt
        // and pass but never create a second active seat.
        claim = await SeatClaim.findOneAndUpdate(
          claimScope,
          {
            $setOnInsert: {
              classroomId,
              source: "stripe_student",
              status: "held",
              metadata: receipt,
              createdBy: "stripe_webhook",
              updatedBy: "stripe_webhook",
            },
          },
          { upsert: true, new: true },
        );
      }
      if (!claim) throw error;
    }
    // Only the server-selected roster row travels through checkout. A
    // different sign-in email must not lose a match made by student ID.
    if (
      claim.status === "active" &&
      metadata.rosterSeatId &&
      !claim.rosterSeatId
    ) {
      const rosterSeat =
        await require("../licensing/rosterSeat.model").findOneAndUpdate(
          {
            _id: metadata.rosterSeatId,
            organization: organizationId,
            classroomId,
            $or: [
              { status: "reserved" },
              { status: "claimed", claimedBy: purchaserUserId },
            ],
          },
          {
            $set: {
              status: "claimed",
              claimedBy: purchaserUserId,
              claimedAt: paidAt,
              updatedBy: "stripe_webhook",
            },
          },
        );
      if (rosterSeat) {
        claim.rosterSeatId = rosterSeat._id;
        await claim.save();
      } else {
        claim.status = "held";
        await claim.save();
      }
    }
    result = { claim, held: claim.status === "held" };
  } else {
    throw new Error(`Unknown Stripe checkout type: ${type}`);
  }

  record = await StripeCheckoutRecord.findOneAndUpdate(
    { _id: processingRecord._id, status: "processing" },
    {
      $set: {
        status: "completed",
        ...(type === "student_seat" && {
          enrollmentState: result.held ? "held" : "pending",
          nextCheckAt: result.held ? null : new Date(),
          "metadata.paymentStatus": "paid",
          "metadata.paidAt": paidAt,
        }),
        processedAt: new Date(),
        updatedBy: "stripe_webhook",
      },
      $unset: { purchaseKey: 1 },
    },
    { new: true },
  );
  if (!record)
    return {
      duplicate: true,
      record: await StripeCheckoutRecord.findById(processingRecord._id),
    };

  return { duplicate: false, type, record, ...result };
}

// A late or replayed failure must never replace a successful fulfillment.
// A later paid confirmation can still promote this receipt to completed.
async function recordPaymentFailure(session, at) {
  const { type, organizationId, purchaserUserId, classroomId, quantity } =
    session.metadata || {};
  if (
    !session.id ||
    !organizationId ||
    !purchaserUserId ||
    !["student_seat", "org_seats"].includes(type) ||
    session.payment_status !== "unpaid"
  )
    return { ignored: true };
  await StripeCheckoutRecord.init();
  const pending = await StripeCheckoutRecord.updateOne(
    {
      stripeSessionId: session.id,
      organization: organizationId,
      type,
      purchaserUserId,
      status: "pending",
    },
    {
      $set: {
        status: "failed",
        processedAt: at,
        "metadata.paymentStatus": "unpaid",
        updatedBy: "stripe_webhook",
      },
      $unset: { purchaseKey: 1, nextCheckAt: 1 },
    },
  );
  if (pending.matchedCount) return { received: true };
  await StripeCheckoutRecord.updateOne(
    { stripeSessionId: session.id },
    {
      $setOnInsert: {
        type,
        organization: organizationId,
        purchaserUserId,
        classroomId: classroomId || undefined,
        quantity: type === "student_seat" ? 1 : Number(quantity),
        status: "failed",
        processedAt: at,
        createdDate: at,
        updatedDate: at,
        metadata: { paymentStatus: "unpaid", failure: "async_payment_failed" },
        createdBy: "stripe_webhook",
        updatedBy: "stripe_webhook",
      },
    },
    { upsert: true, timestamps: false },
  );
  return { received: true };
}

async function handleStripeWebhookEvent(event) {
  if (
    process.env.SCALE_WORKSPACE_ID &&
    event.data?.object?.metadata?.scaleWorkspace !==
      process.env.SCALE_WORKSPACE_ID
  )
    return { ignored: true };
  switch (event.type) {
    case "checkout.session.async_payment_failed":
      return recordPaymentFailure(
        event.data.object,
        new Date(event.created * 1000),
      );
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      if (event.data.object.payment_status !== "paid") return { ignored: true };
      return processCheckoutSessionCompleted(
        event.data.object,
        event.created ? new Date(event.created * 1000) : new Date(),
      );
    default:
      return { ignored: true, type: event.type };
  }
}

module.exports = {
  verifyWebhookSignature,
  handleStripeWebhookEvent,
  processCheckoutSessionCompleted,
};
