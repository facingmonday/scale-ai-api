const Classroom = require("../classroom/classroom.model");
const Organization = require("../organizations/organization.model");
const RosterSeat = require("./rosterSeat.model");
const SeatClaim = require("./seatClaim.model");
const SeatPool = require("./seatPool.model");
const OrgSeatReservation = require("./orgSeatReservation.model");
const Enrollment = require("../enrollment/enrollment.model");
const Member = require("../members/member.model");
const {
  createOrgSeatCheckoutSession,
  createStudentSeatCheckoutSession,
  getStripeClient,
} = require("../stripe/stripe.service");
const { isStripeConfigured } = require("../stripe/stripe.config");
const {
  processCheckoutSessionCompleted,
} = require("../stripe/stripe.webhook.service");
const StripeCheckoutRecord = require("./stripeCheckoutRecord.model");
const { PLAN_CATALOG, PLAN_KEYS } = require("./planCatalog");
const rosterReview = require("./rosterReview");

function getClerkPrimaryEmail(clerkUser) {
  const primaryEmailObj = clerkUser?.emailAddresses?.find(
    (email) => email.id === clerkUser?.primaryEmailAddressId,
  );
  return primaryEmailObj?.emailAddress;
}

exports.getPlans = async function getPlans(req, res) {
  return res.json({
    success: true,
    data: PLAN_CATALOG,
  });
};

exports.getSummary = async function getSummary(req, res, next) {
  try {
    const data = await SeatPool.getBillingSummary({
      user: req.user,
      organization: req.organization,
    });
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
};

exports.getClassroomSummary = async function getClassroomSummary(
  req,
  res,
  next,
) {
  try {
    const { classroomId } = req.params;
    const classroom = await Classroom.validateAdminAccess(
      classroomId,
      req.clerkUser.id,
      req.organization._id,
    );
    const summary = await Classroom.getClassroomSeatSummary(classroom._id);
    return res.json({
      success: true,
      data: {
        classroom: {
          _id: classroom._id,
          name: classroom.name,
          joinPolicy: classroom.joinPolicy,
          allowedDomains: classroom.allowedDomains || [],
          allowAnonymousJoin: classroom.allowAnonymousJoin !== false,
        },
        ...summary,
      },
    });
  } catch (error) {
    return next(error);
  }
};

function rosterHandler(preview){
  return async (req,res,next)=>{
    try{
      const classroom=await Classroom.validateAdminAccess(req.params.classroomId,req.clerkUser.id,req.organization._id);
      const data=await rosterReview.run(classroom,req.clerkUser.id,req.body||{},preview);
      return res.set("Cache-Control","private, no-store").json({success:true,data});
    }catch(error){
      if(error.statusCode)return res.status(error.statusCode).json({error:error.message});
      return next(error);
    }
  };
}
exports.previewRoster=rosterHandler(true);
exports.importRoster=rosterHandler(false);

exports.clearRoster = async function clearRoster(req, res, next) {
  try {
    const { classroomId } = req.params;
    await Classroom.validateAdminAccess(
      classroomId,
      req.clerkUser.id,
      req.organization._id,
    );

    const result = await RosterSeat.clearForClassroom({
      classroomId,
      organizationId: req.organization._id,
      updatedBy: req.clerkUser.id,
    });

    return res.json({ success: true, data: result });
  } catch (error) {
    return next(error);
  }
};

exports.removeRosterSeat = async function removeRosterSeat(req, res, next) {
  try {
    const { classroomId, seatId } = req.params;
    await Classroom.validateAdminAccess(
      classroomId,
      req.clerkUser.id,
      req.organization._id,
    );

    const result = await RosterSeat.removeSeat({
      classroomId,
      organizationId: req.organization._id,
      seatId,
      updatedBy: req.clerkUser.id,
    });

    if (!result) {
      return res.status(404).json({
        success: false,
        error: "Roster seat not found",
      });
    }

    return res.json({ success: true, data: result });
  } catch (error) {
    return next(error);
  }
};

exports.getRosterSeats = async function getRosterSeats(req, res, next) {
  try {
    const { classroomId } = req.params;
    await Classroom.validateAdminAccess(
      classroomId,
      req.clerkUser.id,
      req.organization._id,
    );

    const seats = await RosterSeat.find({
      classroomId,
      organization: req.organization._id,
    }).sort({ status: 1, email: 1 }).lean();
    const data=await rosterReview.progress({classroomId,organization:req.organization._id},seats);
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
};

exports.createStudentCheckout = async function createStudentCheckout(
  req,
  res,
  next,
) {
  try {
    const { classroomId, orgId } = req.body || {};
    if (!classroomId) {
      return res.status(400).json({
        success: false,
        error: "classroomId is required",
      });
    }

    if (!isStripeConfigured()) {
      return res.status(501).json({
        success: false,
        error: "Stripe checkout is not configured.",
      });
    }

    const organization = orgId
      ? await Organization.findOne({ clerkOrganizationId: orgId })
      : req.organization;

    if (!organization) {
      return res.status(404).json({
        success: false,
        error: "Organization not found",
      });
    }

    const classroom = await Classroom.findOne({
      _id: classroomId,
      organization: organization._id,
    });

    if (!classroom) {
      return res.status(404).json({
        success: false,
        error: "Classroom not found",
      });
    }

    const email = getClerkPrimaryEmail(req.clerkUser);
    await require("./enrollmentWindow").check(classroom, req.user, { email });
    const join = require("./joinPolicy");
    join.assertJoinPolicyAllowed({
      classroom,
      organization,
      joinPolicy: classroom.joinPolicy,
      joinSource: "invite_link",
    });
    if (classroom.allowAnonymousJoin === false || classroom.joinPolicy === "roster_only") {
      const rosterSeat = await require("./enrollmentWindow").reservation(
        classroom,
        email || SeatClaim.getPrimaryEmail(req.user),
      );
      join.assertRosterAccessAllowed({
        classroom,
        rosterSeat,
        joinPolicy: classroom.joinPolicy,
      });
    }
    const session = await createStudentSeatCheckoutSession({
      organization,
      member: req.user,
      classroom,
      customerEmail: getClerkPrimaryEmail(req.clerkUser),
    });

    return res.json({
      success: true,
      data: {
        checkoutUrl: session.url,
        sessionId: session.id,
        planKey: PLAN_KEYS.STUDENT_CLASS_PASS,
      },
    });
  } catch (error) {
    return next(error);
  }
};

exports.createOrgCheckout = async function createOrgCheckout(req, res, next) {
  try {
    const { quantity } = req.body || {};
    const seatCount = Math.max(Number(quantity || 1), 1);

    if (!isStripeConfigured()) {
      return res.status(501).json({
        success: false,
        error: "Stripe checkout is not configured.",
      });
    }

    const session = await createOrgSeatCheckoutSession({
      organization: req.organization,
      member: req.user,
      quantity: seatCount,
      customerEmail: getClerkPrimaryEmail(req.clerkUser),
    });

    return res.json({
      success: true,
      data: {
        checkoutUrl: session.url,
        sessionId: session.id,
        planKey: PLAN_KEYS.ORG_SEATS,
        quantity: seatCount,
      },
    });
  } catch (error) {
    return next(error);
  }
};

exports.getOrgCheckoutStatus = async function getOrgCheckoutStatus(req, res, next) {
  try {
    const sessionId = String(req.query.sessionId || "");
    if (!sessionId) return res.status(400).json({ error: "sessionId is required" });
    const record = await StripeCheckoutRecord.findOne({
      stripeSessionId: sessionId,
      organization: req.organization._id,
      purchaserUserId: req.user._id,
      type: "org_seats",
    }).select("status").lean();
    // Only a committed seat credit is a successful return from Checkout.
    const status = ["completed", "failed"].includes(record?.status) ? record.status : "pending";
    return res.set("Cache-Control", "no-store").json({ success: true, data: { status } });
  } catch (error) {
    return next(error);
  }
};

exports.getStudentCheckoutStatus = async function getStudentCheckoutStatus(
  req,
  res,
  next,
) {
  try {
    const sessionId = String(req.query.sessionId || "");
    if (!sessionId) {
      return res.status(400).json({
        success: false,
        error: "sessionId is required",
      });
    }

    if (!isStripeConfigured()) {
      return res.status(501).json({
        success: false,
        error: "Stripe checkout is not configured.",
      });
    }

    const session = await getStripeClient().checkout.sessions.retrieve(sessionId);
    const metadata = session.metadata || {};
    const isOwnedStudentCheckout =
      metadata.type === "student_seat" &&
      Boolean(metadata.organizationId) &&
      String(metadata.purchaserUserId || "") === String(req.user._id);

    if (!isOwnedStudentCheckout) {
      return res.status(404).json({
        success: false,
        error: "Checkout session not found",
      });
    }

    if (session.payment_status !== "paid") {
      const failed = session.status === "complete" && await StripeCheckoutRecord.exists({
        stripeSessionId: session.id,
        organization: metadata.organizationId,
        purchaserUserId: req.user._id,
        type: "student_seat",
        status: "failed",
      });
      return res.json({
        success: true,
        data: {
          status: failed || session.status === "expired" ? "failed" : "pending",
          paymentStatus: session.payment_status || "unpaid",
        },
      });
    }

    let record = await StripeCheckoutRecord.findOne({
      stripeSessionId: session.id,
      organization: metadata.organizationId,
      purchaserUserId: req.user._id,
      type: "student_seat",
    });

    if (record?.status !== "completed") {
      // Stripe normally invokes this through the webhook endpoint. Replaying the
      // same idempotent handler here recovers a delayed or failed delivery.
      // A delayed browser return cannot establish when payment completed.
      // Wait for the signed event if using the current time could reject it.
      const room = await Classroom.findOne({
        _id: metadata.classroomId,
        organization: metadata.organizationId,
      });
      if (
        room?.enrollmentEndsAt &&
        Date.now() > +room.enrollmentEndsAt + require("./enrollmentWindow").graceMs
      ) {
        return res.json({
          success: true,
          data: { status: "pending", paymentStatus: session.payment_status },
        });
      }
      const result = await processCheckoutSessionCompleted(session);
      record = result.record;
    }

    return res.json({
      success: true,
      data: {
        status: "completed",
        paymentStatus: session.payment_status,
        processedAt: record?.processedAt || null,
      },
    });
  } catch (error) {
    return next(error);
  }
};

exports.getStudentAccess = async function getStudentAccess(req, res, next) {
  try {
    const claims = await SeatClaim.find({
      organization: req.organization._id,
      userId: req.user._id,
      status: { $in: ["active", "held"] },
    })
      .populate({
        path: "classroomId",
        select: "name description",
        match: { $nor: [{ closedAccess: "none", closesAt: { $lte: new Date() } }] },
      })
      .populate("seatPoolId", "planKey status")
      .sort({ claimedAt: -1 });

    return res.json({ success: true, data: claims });
  } catch (error) {
    return next(error);
  }
};

exports.getSeatPools = async function getSeatPools(req, res, next) {
  try {
    const pool = await SeatPool.findOrCreateOrgSeatPool(
      req.organization,
      req.clerkUser.id,
    );
    return res.json({ success: true, data: [pool] });
  } catch (error) {
    return next(error);
  }
};

exports.getSeatReservations = async function getSeatReservations(req, res, next) {
  try {
    const reservations = await OrgSeatReservation.listReservations(req.organization._id);
    return res.json({ success: true, data: reservations });
  } catch (error) {
    return next(error);
  }
};

exports.createSeatReservation = async function createSeatReservation(
  req,
  res,
  next,
) {
  try {
    const { email } = req.body || {};
    if (!email) {
      return res.status(400).json({
        success: false,
        error: "email is required",
      });
    }

    const reservation = await OrgSeatReservation.createReservation({
      organization: req.organization,
      email,
      createdBy: req.clerkUser.id,
    });

    return res.status(201).json({ success: true, data: reservation });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        error: error.message,
        code: error.code,
        details: error.details,
      });
    }
    return next(error);
  }
};

exports.revokeSeatReservation = async function revokeSeatReservation(
  req,
  res,
  next,
) {
  try {
    const { id } = req.params;
    const reservation = await OrgSeatReservation.revokeReservation({
      organization: req.organization,
      reservationId: id,
      updatedBy: req.clerkUser.id,
    });

    return res.json({ success: true, data: reservation });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        error: error.message,
        code: error.code,
        details: error.details,
      });
    }
    return next(error);
  }
};

exports.grantSeat = async function grantSeat(req, res, next) {
  try {
    const { userId, email, classroomId, source, reason } = req.body || {};
    const normalizedEmail = String(email || "")
      .trim()
      .toLowerCase();

    if ((!userId && !normalizedEmail) || !classroomId) {
      return res.status(400).json({
        success: false,
        error: "classroomId and either email or userId are required",
      });
    }

    const classroom = await Classroom.validateAdminAccess(
      classroomId,
      req.clerkUser.id,
      req.organization._id
    );

    const member = normalizedEmail
      ? await Member.findByEmail(normalizedEmail)
      : await Member.findById(userId);
    const organizationMembership = member?.getOrganizationMembership(
      req.organization,
    );
    if (!member || !organizationMembership) {
      return res.status(404).json({
        success: false,
        error: normalizedEmail
          ? "No organization member found with that email. Invite the student to the organization first."
          : "Member not found in this organization",
      });
    }

    const result = await Enrollment.grantOrgSeatAndEnroll({
      classroom,
      organization: req.organization,
      member,
      source,
      reason,
      grantedBy: req.clerkUser.id,
    });

    return res.status(201).json({
      success: true,
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        error: error.message,
        code: error.code,
        details: error.details,
      });
    }
    return next(error);
  }
};
