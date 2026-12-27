const { getUsersRoutes } = require("../../lib/routes");
const { clerkClient } = require("@clerk/express");
const Classroom = require("../classroom/classroom.model");
const SeatPool = require("../licensing/seatPool.model");

exports.me = async function (req, res, next) {
  try {
    const { canAdmin, listed } = require("../platform/access");
    const platformAdmin = canAdmin(req);
    const platformMfaRequired = listed(req.clerkUser?.id) && !platformAdmin;
    res.set?.("Cache-Control", "private, no-store");
    if (!req.organization) {
      return res.status(200).json({
        user: {
          _id: req.user._id,
          firstName: req.user.firstName,
          lastName: req.user.lastName,
          email: req.user.email,
          imageUrl: req.user.imageUrl,
        },
        organization: null,
        platformAdmin,
        platformMfaRequired,
        userRole: null,
        activeClassroom: null,
        routes: [],
      });
    }

    const membership = { role: req.isTeacher ? "org:admin" : "org:member" };
    if (
      req.activeClassroom &&
      membership.role !== "org:admin" &&
      (!req.enrollment ||
        require("../classroom/lifecycle").hidden(req.activeClassroom))
    ) {
      req.activeClassroom = null;
      req.classroomRole = null;
    }
    const routes = getUsersRoutes({
      activeClassroom: req.activeClassroom,
      orgRole: membership.role,
      classroomRole: req.classroomRole,
    });

    // Prepare activeClassroom response with variableDefinitions + metricDefinitions
    let activeClassroomResponse = req.activeClassroom;
    if (req.activeClassroom) {
      const [variableDefinitions, metricDefinitions] = await Promise.all([
        Classroom.getAllVariableDefinitionsForClassroom(
          req.activeClassroom._id,
        ),
        Classroom.getAllMetricDefinitionsForClassroom(req.activeClassroom._id),
      ]);

      activeClassroomResponse = {
        ...req.activeClassroom.toObject(),
        lifecycle: require("../classroom/lifecycle").state(req.activeClassroom),
        variableDefinitions,
        metricDefinitions,
        role: req.classroomRole,
        studentId: req.enrollment?.studentId || "",
      };
      // Do not rely only on the model's default projection for shared auth data.
      if (membership.role !== "org:admin")
        delete activeClassroomResponse.gradingSettings;
    }

    const billing = await SeatPool.getBillingSummary({
      user: req.user,
      organization: req.organization,
      teacher: req.isTeacher,
      platform: req.platform,
      teacherId: req.platform ? req.activeClassroom?.ownership : undefined,
      mode: req.platform ? req.activeClassroom?.fundingMode : undefined,
    });

    res.status(200).json({
      routes,
      platformAdmin,
      platformMfaRequired,
      userRole: membership.role,
      organization: {
        id: req.organization.clerkOrganizationId,
        _id: req.organization._id,
        name: req.organization.name,
        fundingMode: req.organization.fundingMode,
      },
      activeClassroom: activeClassroomResponse,
      billing,
      user: {
        _id: req.user._id,
        firstName: req.user.firstName,
        lastName: req.user.lastName,
        email: req.user.email,
        imageUrl: req.user.imageUrl,
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.setActiveClassroom = async function (req, res, next) {
  try {
    const { classroomId } = req.body;
    if (req.platform) {
      if (
        classroomId &&
        !(await Classroom.exists({
          _id: classroomId,
          organization: req.organization._id,
        }))
      )
        return res.status(404).json({ error: "Classroom not found." });
      req.auditClassroom = classroomId;
      return res.json({
        activeClassroom: classroomId ? { _id: classroomId } : null,
      });
    }
    // If classroomId is null/empty, clear the active classroom
    if (!classroomId) {
      // Update Clerk publicMetadata
      await clerkClient.users.updateUserMetadata(req.user.clerkUserId, {
        publicMetadata: {
          ...req.user.publicMetadata,
          activeClassroom: null,
        },
      });

      // Also update local MongoDB for consistency
      req.user.publicMetadata.activeClassroom = null;
      req.user.activeClassroom = {
        classroomId: null,
        role: null,
        setAt: null,
      };
      await req.user.save();

      return res.status(200).json({
        message: "Active classroom cleared",
        activeClassroom: null,
      });
    }

    // Verify the classroom exists and belongs to the organization
    const classroom = await Classroom.findById(classroomId);

    if (!classroom) {
      return res.status(404).json({
        error: "Classroom not found",
      });
    }

    if (classroom.organization.toString() !== req.organization._id.toString()) {
      return res.status(403).json({
        error: "Classroom does not belong to your organization",
      });
    }

    // Verify user is enrolled in this classroom
    const Enrollment = require("../enrollment/enrollment.model");
    const enrollment = await Enrollment.findOne({
      classroomId: classroomId,
      userId: req.user._id,
      organization: req.organization._id,
      role: req.isTeacher ? "admin" : "member",
      isRemoved: false,
    });

    if (!enrollment) {
      return res.status(403).json({
        error: "You are not enrolled in this classroom",
      });
    }

    if (
      enrollment.role === "admin" &&
      !require("../organizations/teacherAccess").hasTeacherAccess(
        req.clerkMembership,
        req.organization.clerkOrganizationId,
      )
    ) {
      return res
        .status(403)
        .json({
          error: "Teacher invitation required.",
          code: "TEACHER_INVITE_REQUIRED",
        });
    }
    if (
      enrollment.role !== "admin" &&
      require("../classroom/lifecycle").hidden(classroom)
    )
      return res
        .status(403)
        .json({ error: "This classroom is closed.", code: "CLASSROOM_CLOSED" });
    const [variableDefinitions, metricDefinitions] = await Promise.all([
      Classroom.getAllVariableDefinitionsForClassroom(classroomId),
      Classroom.getAllMetricDefinitionsForClassroom(classroomId),
    ]);

    // Prepare activeClassroom data
    const activeClassroomData = {
      classroomId: classroom._id.toString(),
      classroomName: classroom.name,
      role: enrollment.role, // "admin" or "member" from enrollment
      setAt: new Date().toISOString(),
    };

    // Update Clerk publicMetadata (source of truth for frontend)
    await clerkClient.users.updateUserMetadata(req.user.clerkUserId, {
      publicMetadata: {
        ...req.user.publicMetadata,
        activeClassroom: activeClassroomData,
      },
    });

    // Also update local MongoDB for consistency and backend convenience
    req.user.publicMetadata.activeClassroom = activeClassroomData;
    req.user.activeClassroom = {
      classroomId: classroom._id,
      role: enrollment.role,
      setAt: new Date(),
    };

    await req.user.save();

    res.status(200).json({
      message: "Active classroom set successfully",
      activeClassroom: {
        _id: classroom._id,
        lifecycle: require("../classroom/lifecycle").state(classroom),
        name: classroom.name,
        startingCapital: classroom.startingCapital,
        operatingDefaults: classroom.operatingDefaults,
        role: enrollment.role,
        studentId: enrollment.studentId || "",
        variableDefinitions,
        metricDefinitions,
      },
    });
  } catch (error) {
    next(error);
  }
};
