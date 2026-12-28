const Organization = require("./organization.model");
const { clerkClient } = require("@clerk/express");
const { isSuspendedTeacher, isTeacherMembership } = require("./teacherAccess");
const { pages } = require("../platform/staff");

// Memberships from archived schools never enter the school switcher.
exports.getAllOrganizations = async (req, res, next) => {
  try {
    const memberships = await pages((page) =>
      clerkClient.users.getOrganizationMembershipList({
        userId: req.clerkUser.id,
        ...page,
      }),
    );
    const ids = memberships
      .filter(
        (m) =>
          m.publicMetadata?.isActive !== false &&
          !isSuspendedTeacher(m, m.organization.id),
      )
      .map((m) => m.organization.id);
    const schools = await Organization.find({
      clerkOrganizationId: { $in: ids },
      ...Organization.workspaceFilter(),
    })
      .select("name slug clerkOrganizationId imageUrl")
      .lean();
    // Offer enrolled classrooms even when Clerk has no active school or
    // the student was last working in a different organization.
    const studentSchools = schools.filter((s) =>
      memberships.some(
        (m) =>
          m.organization.id === s.clerkOrganizationId &&
          m.role === "org:member" &&
          !isTeacherMembership(m, s.clerkOrganizationId),
      ),
    );
    const classrooms = await visibleClassrooms(req.user._id, studentSchools);
    res.json({
      success: true,
      data: schools.map((o) => ({
        ...o,
        id: o.clerkOrganizationId,
        classrooms: classrooms.get(String(o._id)) || [],
      })),
    });
  } catch (error) {
    next(error);
  }
};

async function visibleClassrooms(userId, schools) {
  const bySchool = new Map();
  if (!schools.length) return bySchool;
  const enrollments = await require("../enrollment/enrollment.model")
    .find({
      userId,
      organization: { $in: schools.map((s) => s._id) },
      isRemoved: false,
      role: "member",
    })
    .select("classroomId organization")
    .lean();
  if (!enrollments.length) return bySchool;
  const rooms = await require("../classroom/classroom.model")
    .find({
      isActive: true,
      $or: enrollments.map((e) => ({
        _id: e.classroomId,
        organization: e.organization,
      })),
    })
    .select("name organization closesAt closedAccess")
    .sort({ name: 1 })
    .lean();
  for (const room of require("../classroom/learnerAccess").list(rooms, false)) {
    const key = String(room.organization);
    if (!bySchool.has(key)) bySchool.set(key, []);
    bySchool.get(key).push({ id: String(room._id), name: room.name });
  }
  return bySchool;
}
