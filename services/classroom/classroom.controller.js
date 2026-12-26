const Classroom = require("./classroom.model");
const {
  evaluateClassroomReadiness,
} = require("./classroomReadiness.service");
const Member = require("../members/member.model");
const Enrollment = require("../enrollment/enrollment.model");
const { sendEmail } = require("../../lib/sendGrid/sendEmail");

/**
 * Create a new class
 * POST /api/admin/class
 */
exports.createClass = async function (req, res) {
  try {
    const {
      name,
      description,
      imageUrl,
      templateId,
      billingMode,
      joinPolicy,
      studentPaysAllowed,
      allowedDomains,
      accessCode,
      allowAnonymousJoin,
    } = req.body;
    const memberId = req.user._id;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    if (!memberId || !organizationId) {
      return res.status(404).json({ error: "Member not found" });
    }

    if (!name) {
      return res.status(400).json({ error: "Class name is required" });
    }

    await Classroom.requireCanCreateClassroom({ organization: req.organization });

    const ClassroomTemplate = require("../classroomTemplate/classroomTemplate.model");
    const templateQuery = {
      organization:organizationId, isActive:true,
      ...(templateId ? {_id:templateId} : {key:ClassroomTemplate.GLOBAL_DEFAULT_KEY}),
    };
    let templateToApply = await ClassroomTemplate.findOne(templateQuery);
    if (!templateId && !templateToApply) {
      await ClassroomTemplate.copyGlobalToOrganization(organizationId,clerkUserId);
      templateToApply = await ClassroomTemplate.findOne(templateQuery);
    }
    if (!templateToApply) return res.status(400).json({error:"Classroom template unavailable"});
    const { startingCapital, operatingDefaults, cashRule, prompts } =
      templateToApply.validateEconomics();
    // Create classroom
    const newClassroom = new Classroom({
      startingCapital,
      operatingDefaults,
      cashRule,
      enrollmentDays: req.body.enrollmentDays,
      prompts: prompts?.length ? prompts : ClassroomTemplate.getDefaultClassroomPrompts(),
      name,
      description: description || "",
      imageUrl: imageUrl || null,
      isActive: true,
      billingMode: billingMode || "student_paid",
      joinPolicy: joinPolicy || "invite_link",
      studentPaysAllowed: studentPaysAllowed !== false,
      allowedDomains: Array.isArray(allowedDomains) ? allowedDomains : [],
      accessCode: accessCode || "",
      allowAnonymousJoin: allowAnonymousJoin !== false,
      ownership: memberId, // Set ownership to the creator
      organization: organizationId,
      createdBy: clerkUserId,
      updatedBy: clerkUserId,
    });

    await newClassroom.saveWithReservation();

    // Auto-enroll creator as admin enrollment using Enrollment model
    await Enrollment.enrollUser(
      newClassroom._id,
      memberId,
      "admin",
      organizationId,
      clerkUserId,
    );

    const templateApplyStats = await templateToApply.applyToClassroom({
      classroomId:newClassroom._id, organizationId, clerkUserId,
    });

    res.status(201).json({
      success: true,
      data: newClassroom,
      ...(templateApplyStats && {
        templateApply: templateApplyStats,
      }),
    });
  } catch (error) {
    console.error("Error creating class:", error);
    if (error.name === "ValidationError") {
      return res.status(400).json({ error: error.message });
    }
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        error: error.message,
        code: error.code,
        details: error.details,
      });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get class dashboard
 * GET /api/admin/class/:classroomId/dashboard
 */
exports.getClassDashboard = async function (req, res) {
  try {
    const { classroomId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Validate admin access
    await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    // Get dashboard data
    const dashboard = await Classroom.getDashboard(classroomId, organizationId);

    res.json(dashboard);
  } catch (error) {
    console.error("Error getting class dashboard:", error);
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Return server-computed readiness for previewing, processing, or rerunning a
 * challenge. This endpoint is intentionally classroom-scoped so the teacher
 * dashboard can also report configuration readiness before a challenge exists.
 */
exports.getClassroomPreflight = async function (req, res) {
  try {
    const { classroomId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;
    const challengeId = req.query.challengeId || null;
    const operation = req.query.operation || "process";

    await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    const readiness = await evaluateClassroomReadiness({
      classroomId,
      organizationId,
      challengeId,
      operation,
    });

    res.json(readiness);
  } catch (error) {
    console.error("Error checking classroom readiness:", error);
    if (error.message?.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    const statusCode = error.statusCode ||
      (error.message === "Class not found" ? 404 : 500);
    res.status(statusCode).json({ error: error.message });
  }
};

exports.getStudentDashboard = async function (req, res) {
  try {
    const { classroomId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Validate student access
    await Classroom.validateStudentAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    // Get dashboard data
    const dashboard = await Classroom.getStudentDashboard(
      classroomId,
      organizationId,
      req.user._id,
    );

    res.json({
      success: true,
      data: dashboard,
    });
  } catch (error) {
    console.error("Error getting student dashboard:", error);
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Read or manage the classroom cutoff without changing ordinary class settings.
 */
exports.lifecycle = async function (req, res) {
  try {
    const room = await Classroom.validateAdminAccess(
      req.params.classroomId,
      req.clerkUser.id,
      req.organization._id,
    );
    const lifecycle = require("./lifecycle");
    const data =
      req.method === "GET"
        ? lifecycle.state(room)
        : await lifecycle.change(room, req.body, req.clerkUser.id);
    return res.set("Cache-Control", "no-store").json({ success: true, data });
  } catch (err) {
    const status =
      err.statusCode ||
      (err.message === "Class not found"
        ? 404
        : err.message.includes("Insufficient permissions")
          ? 403
          : err.name === "CastError"
            ? 400
            : 500);
    return res
      .status(status)
      .json({ error: err.message, code: err.code, details: err.details });
  }
};

exports.updateClass = async function (req, res) {
  try {
    const { classroomId } = req.params;
    const {
      name,
      description,
      imageUrl,
      isActive,
      prompts,
      billingMode,
      joinPolicy,
      studentPaysAllowed,
      allowedDomains,
      accessCode,
      allowAnonymousJoin,
      automationSettings,
    } = req.body;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Validate admin access
    const classroom = await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    if (req.body.gradingSettings !== undefined) {
      classroom.gradingSettings = { defaultChallengePoints: require("../../lib/gradingSettings").validatePoints(req.body.gradingSettings?.defaultChallengePoints, "defaultChallengePoints") };
    }

    // Update allowed fields
    if (name !== undefined) {
      classroom.name = name;
    }
    if (description !== undefined) {
      classroom.description = description;
    }
    if (imageUrl !== undefined) {
      classroom.imageUrl = imageUrl || null;
    }
    if (isActive !== undefined) {
      classroom.isActive = isActive;
    }
    if (billingMode !== undefined) {
      classroom.billingMode = billingMode;
    }
    if (joinPolicy !== undefined) {
      classroom.joinPolicy = joinPolicy;
    }
    if (studentPaysAllowed !== undefined) {
      classroom.studentPaysAllowed = !!studentPaysAllowed;
    }
    if (allowedDomains !== undefined) {
      classroom.allowedDomains = Array.isArray(allowedDomains)
        ? allowedDomains
            .map((domain) => String(domain).trim().toLowerCase())
            .filter(Boolean)
        : [];
    }
    if (accessCode !== undefined) {
      classroom.accessCode = accessCode || "";
    }
    if (allowAnonymousJoin !== undefined) {
      classroom.allowAnonymousJoin = !!allowAnonymousJoin;
    }
    if (automationSettings !== undefined) {
      if (
        automationSettings?.timezone &&
        !require("luxon").DateTime.now().setZone(automationSettings.timezone).isValid
      ) {
        return res.status(400).json({ error: "Choose a valid classroom time zone." });
      }
      classroom.automationSettings = automationSettings;
    }

    // Update classroom prompts (optional)
    // - omit prompts => no change
    // - prompts: null => clear prompts
    // - prompts: [{ role, content }] => replace prompts
    if (prompts !== undefined) {
      if (prompts === null) {
        classroom.prompts = [];
      } else {
        if (!Array.isArray(prompts)) {
          return res.status(400).json({ error: "prompts must be an array" });
        }

        const allowedRoles = new Set([
          "system",
          "user",
          "assistant",
          "developer",
        ]);
        const normalized = prompts.map((p) => ({
          role: typeof p?.role === "string" ? p.role.trim() : "",
          content: typeof p?.content === "string" ? p.content : "",
        }));

        for (const p of normalized) {
          if (!allowedRoles.has(p.role)) {
            return res.status(400).json({
              error:
                "prompts[].role must be one of: system, user, assistant, developer",
            });
          }
          if (!p.content) {
            return res.status(400).json({
              error: "prompts[].content is required",
            });
          }
        }

        classroom.prompts = normalized;
      }
    }

    classroom.updatedBy = clerkUserId;
    await classroom.save();

    res.json({
      success: true,
      message: "Classroom updated successfully",
      data: classroom,
    });
  } catch (error) {
    console.error("Error updating classroom:", error);
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    if (error.name === "ValidationError") {
      return res.status(400).json({ error: error.message });
    }
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        error: error.message,
        code: error.code,
        details: error.details,
      });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get all classrooms
 * GET /api/admin/class
 */
exports.getAllClassrooms = async function (req, res) {
  try {
    const classrooms = await Classroom.find({
      organization: req.organization._id,
    }).populate({
      path: "ownership",
      select: "firstName lastName",
    });

    const admin = req.user.getOrganizationMembership?.(req.organization)?.role === "org:admin";
    const { list } = require("./learnerAccess");
    const rooms = list(classrooms, admin);
    if (!admin) {
      const enrollment = require("../licensing/enrollmentWindow");
      const email = req.clerkUser?.emailAddresses?.find(
        (e) => e.id === req.clerkUser.primaryEmailAddressId,
      )?.emailAddress;
      const expiredIds = rooms.filter((r) => enrollment.expired(r)).map((r) => r._id);
      if (email && expiredIds.length) {
        const seats = await require("../licensing/rosterSeat.model")
          .find({
            classroomId: { $in: expiredIds },
            organization: req.organization._id,
            email: email.toLowerCase(),
            status: "reserved",
          })
          .select("classroomId createdDate")
          .lean();
        for (const room of rooms)
          room.canClaimReservation = seats.some(
            (s) =>
              String(s.classroomId) === String(room._id) &&
              s.createdDate < room.enrollmentEndsAt,
          );
      }
    }
    res.json({
      success: true,
      data: admin ? rooms : rooms.filter((r) => r.lifecycle.status !== "closed"),
    });
  } catch (error) {
    console.error("Error getting all classrooms:", error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Admin: delete all VariableDefinitions (and VariableValues) for a classroom
 * DELETE /api/admin/class/:classroomId/variables
 */
exports.deleteClassroomVariables = async function (req, res) {
  try {
    const { classroomId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    const result =
      await Classroom.adminDeleteAllVariableDefinitionsForClassroom(
        classroomId,
        organizationId,
        { deleteValues: true },
      );

    return res.json({
      success: true,
      message: "Classroom variables cleared",
      data: result,
    });
  } catch (error) {
    console.error("Error deleting classroom variables:", error);
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    return res.status(500).json({ error: error.message });
  }
};

/**
 * Admin: restore classroom from template, wiping defs + values
 * POST /api/admin/class/:classroomId/restore-template
 */
exports.restoreClassroomTemplate = async function (req, res) {
  try {
    const { classroomId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;
    const { templateId, templateKey } = req.body || {};

    await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    const result = await Classroom.adminRestoreTemplateForClassroom(
      classroomId,
      organizationId,
      clerkUserId,
      { templateId, templateKey },
    );

    return res.json({
      success: true,
      message: "Classroom restored from template",
      data: result,
    });
  } catch (error) {
    if (error.message.startsWith("Cannot restore a template")) return res.status(409).json({error:error.message});
    console.error("Error restoring classroom template:", error);
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    if (error.message === "Template not found") {
      return res.status(404).json({ error: error.message });
    }
    return res.status(500).json({ error: error.message });
  }
};

/**
 * Delete a classroom and all associated data
 * DELETE /api/admin/class/:classroomId
 */
exports.deleteClass = async function (req, res) {
  try {
    const { classroomId } = req.params;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    // Validate admin access
    await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    // Clear this classroom from any member's activeClassroom before deleting
    await Member.clearActiveClassroomForAll(classroomId);

    // Delete classroom and all associated data
    const stats = await Classroom.deleteClassroom(classroomId, organizationId);

    res.json({
      success: true,
      message: "Classroom and all associated data deleted successfully",
      data: stats,
    });
  } catch (error) {
    console.error("Error deleting classroom:", error);
    if (error.message === "Classroom not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message === "Class not found") {
      return res.status(404).json({ error: "Classroom not found" });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Invite student to class
 * POST /api/admin/class/:classroomId/invite
 */
exports.inviteStudent = async function (req, res) {
  try {
    const { classroomId } = req.params;
    const { email } = req.body;
    const organizationId = req.organization._id;
    const clerkUserId = req.clerkUser.id;

    if (!email) {
      return res.status(400).json({ error: "Email is required" });
    }

    // Validate admin access
    const classDoc = await Classroom.validateAdminAccess(
      classroomId,
      clerkUserId,
      organizationId,
    );

    await require("../licensing/enrollmentWindow").check(classDoc, { email });
    // Generate join link for the canonical auth/join flow.
    const baseUrl = process.env.SCALE_APP_HOST || "http://localhost:5173";
    const joinLink = `${baseUrl}/?orgId=${encodeURIComponent(
      req.organization.clerkOrganizationId,
    )}&classroomId=${encodeURIComponent(classroomId)}`;

    // Get sender info
    const senderMember = await Member.findOne({ clerkUserId });
    const senderEmail = await senderMember?.getEmailFromClerk();

    // Send invitation email via SendGrid
    try {
      await sendEmail({
        to: {
          email: email,
        },
        from: {
          email: process.env.SENDGRID_FROM_EMAIL || "noreply@scalelxp.com",
          name: process.env.SENDGRID_FROM_NAME || "SCALE LXP",
        },
        subject: `Invitation to join ${classDoc.name}`,
        html: `
          <h2>You've been invited to join ${classDoc.name}</h2>
          <p>${classDoc.description || "Join this class to get started."}</p>
          <p><a href="${joinLink}">Click here to join the class</a></p>
          <p>Or copy this link: ${joinLink}</p>
        `,
        text: `You've been invited to join ${classDoc.name}. Join here: ${joinLink}`,
      });

      await require("../licensing/rosterSeat.model").updateOne({organization:organizationId,classroomId,email:email.trim().toLowerCase(),status:{$ne:"revoked"}},{$set:{invitedAt:new Date()}}).catch(()=>console.warn("Roster invite tracking unavailable"));
      res.json({
        success: true,
        message: "Invitation sent successfully",
        data: {
          email,
          joinLink,
        },
      });
    } catch (emailError) {
      console.error("Error sending invitation email:", emailError);

      // Provide more helpful error information
      if (emailError.code === 401) {
        console.error(
          "SendGrid authentication failed. Please check SENDGRID_API_KEY environment variable.",
        );
      }

      // Still return success with join link if email fails
      res.json({
        success: true,
        message: "Join link generated (email may have failed)",
        data: {
          email,
          joinLink,
        },
      });
    }
  } catch (error) {
    if (error.statusCode)
      return res.status(error.statusCode).json({ code: error.code, error: error.message });
    console.error("Error inviting student:", error);
    if (error.message === "Class not found") {
      return res.status(404).json({ error: error.message });
    }
    if (error.message.includes("Insufficient permissions")) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};
