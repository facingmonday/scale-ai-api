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

// Billing targets are resolved server-side. A co-teacher can run a class
// without obtaining rights to the owner's private balance or reservations.
exports.poolContext = async (req, res, next) => {
  try {
    if (!req.isTeacher) return next();
    const school = req.organization;
    const available = new Set([school.fundingMode || "shared"]);
    const modes = await Classroom.distinct("fundingMode", {
      organization: school._id,
    });
    for (const mode of modes)
      if (["shared", "professor", "student"].includes(mode))
        available.add(mode);
    req.poolModes = [...available];
    const mode =
      req.get("x-billing-mode") ||
      (req.platform && req.activeClassroom?.fundingMode) ||
      school.fundingMode ||
      "shared";
    if (!available.has(mode))
      return res.status(403).json({ error: "Funding mode unavailable." });
    req.billingMode = mode;
    if (mode === "student") {
      if (req.method !== "GET" || req.path === "/seat-pools")
        return res.status(403).json({ error: "Student payments only." });
    }
    if (mode === "professor") {
      req.billingTeacherId = req.user._id;
      if (req.platform) {
        const teacher = await require("../platform/staff").approvedTeacher(
          school,
          req.get("x-billing-teacher") || req.activeClassroom?.ownership,
        );
        req.billingTeacherName =
          [teacher.firstName, teacher.lastName].filter(Boolean).join(" ") ||
          teacher.email;
        req.billingTeacherId = teacher._id;
        req.auditTarget = String(teacher._id);
      }
    }
    next();
  } catch (error) {
    res
      .status(error.statusCode || 500)
      .json({
        error: error.statusCode
          ? error.message
          : "Cannot resolve billing access.",
      });
  }
};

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
      teacher: req.isTeacher,
      platform: req.platform,
      organization: req.organization,
      teacherId: req.billingTeacherId,
      mode: req.billingMode,
    });
    data.poolModes = req.poolModes;
    if (req.billingTeacherName)
      data.billingTeacherName = req.billingTeacherName;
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
    const seats = await SeatPool.forClassroom(classroom);
    return res.json({
      success: true,
      data: {
        classroom: {
          _id: classroom._id,
          name: classroom.name,
          fundingMode: classroom.fundingMode,
          joinPolicy: classroom.joinPolicy,
          allowedDomains: classroom.allowedDomains || [],
          allowAnonymousJoin: classroom.allowAnonymousJoin !== false,
        },
        ...summary,
        availableSeats: seats.floatingAvailable,
      },
    });
  } catch (error) {
    return next(error);
  }
};

function rosterHandler(preview) {
  return async (req, res, next) => {
    try {
      const classroom = await Classroom.validateAdminAccess(
        req.params.classroomId,
        req.clerkUser.id,
        req.organization._id,
      );
      const data = await rosterReview.run(
        classroom,
        req.clerkUser.id,
        req.body || {},
        preview,
      );
      return res
        .set("Cache-Control", "private, no-store")
        .json({ success: true, data });
    } catch (error) {
      if (error.statusCode)
        return res.status(error.statusCode).json({ error: error.message });
      return next(error);
    }
  };
}
exports.previewRoster = rosterHandler(true);
exports.importRoster = rosterHandler(false);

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
    })
      .sort({ status: 1, email: 1 })
      .lean();
    const data = await rosterReview.progress(
      { classroomId, organization: req.organization._id },
      seats,
    );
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
    const { classroomId, orgId, studentId } = req.body || {};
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

    if (!organization || !Organization.inWorkspace(organization)) {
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
    let rosterSeat;
    if (
      classroom.allowAnonymousJoin === false ||
      classroom.joinPolicy === "roster_only"
    ) {
      rosterSeat = await require("./enrollmentWindow").joinReservation(
        classroom,
        email || SeatClaim.getPrimaryEmail(req.user),
        studentId,
      );
      join.assertRosterAccessAllowed({
        classroom,
        rosterSeat,
        joinPolicy: classroom.joinPolicy,
      });
    }
    // A seat may have become available since the student saw the paywall.
    // Never start a second charge or consume a seat from the checkout endpoint.
    if (
      await SeatClaim.findFunding({
        classroom,
        member: req.user,
        studentEmail: email,
      })
    ) {
      return res.status(409).json({
        success: false,
        code: "SEAT_AVAILABLE",
        error:
          "You have access to a seat. Join the classroom again without paying.",
      });
    }
    const session = await createStudentSeatCheckoutSession({
      organization,
      member: req.user,
      classroom,
      rosterSeatId: rosterSeat?._id,
      customerEmail: email,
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
    const seatCount = Number(quantity ?? 1);

    if (!isStripeConfigured()) {
      return res.status(501).json({
        success: false,
        error: "Stripe checkout is not configured.",
      });
    }

    if (!Number.isSafeInteger(seatCount) || seatCount < 1)
      return res.status(400).json({ error: "Invalid quantity." });
    const session = await createOrgSeatCheckoutSession({
      teacherId: req.billingTeacherId,
      mode: req.billingMode,
      platform: req.platform,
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

exports.getOrgCheckoutStatus = async function getOrgCheckoutStatus(
  req,
  res,
  next,
) {
  try {
    const sessionId = String(req.query.sessionId || "");
    if (!sessionId)
      return res.status(400).json({ error: "sessionId is required" });
    const record = await StripeCheckoutRecord.findOne({
      stripeSessionId: sessionId,
      organization: req.organization._id,
      purchaserUserId: req.user._id,
      type: "org_seats",
    })
      .select("status")
      .lean();
    // Only a committed seat credit is a successful return from Checkout.
    const status = ["completed", "failed"].includes(record?.status)
      ? record.status
      : "pending";
    return res
      .set("Cache-Control", "no-store")
      .json({ success: true, data: { status } });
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

    const session =
      await getStripeClient().checkout.sessions.retrieve(sessionId);
    const metadata = session.metadata || {};
    const isOwnedStudentCheckout =
      (!process.env.SCALE_WORKSPACE_ID ||
        metadata.scaleWorkspace === process.env.SCALE_WORKSPACE_ID) &&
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
      const failed =
        session.status === "complete" &&
        (await StripeCheckoutRecord.exists({
          stripeSessionId: session.id,
          organization: metadata.organizationId,
          purchaserUserId: req.user._id,
          type: "student_seat",
          status: "failed",
        }));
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
        Date.now() >
          +room.enrollmentEndsAt + require("./enrollmentWindow").graceMs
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
        match: {
          $nor: [{ closedAccess: "none", closesAt: { $lte: new Date() } }],
        },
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
      { teacherId: req.billingTeacherId },
    );
    return res.json({ success: true, data: [pool] });
  } catch (error) {
    return next(error);
  }
};

exports.getSeatReservations = async function getSeatReservations(
  req,
  res,
  next,
) {
  try {
    const reservations =
      req.billingMode === "student"
        ? []
        : await OrgSeatReservation.listReservations(
            req.organization._id,
            req.billingTeacherId,
          );
    for (const r of reservations) {
      delete r.claimedClassroomId;
      delete r.claimedBy;
    }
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
      teacherId: req.billingTeacherId,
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
      teacherId: req.billingTeacherId,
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
    const { userId, email, classroomId, reason } = req.body || {};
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
      req.organization._id,
    );

    const member = normalizedEmail
      ? await Member.findByEmail(normalizedEmail)
      : await Member.findById(userId);
    const organizationMembership = member?.getOrganizationMembership(
      req.organization,
    );
    if (!member || !organizationMembership || organizationMembership.teacher) {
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
      studentEmail:
        normalizedEmail ||
        (await member.getEmailFromClerk?.({ throwOnError: true })),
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
