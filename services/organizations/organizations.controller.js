const Organization = require("./organization.model");
const { clerkClient } = require("@clerk/express");
const { isSuspendedTeacher } = require("./teacherAccess");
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
      .filter((m) => !isSuspendedTeacher(m, m.organization.id))
      .map((m) => m.organization.id);
    const schools = await Organization.find({
      clerkOrganizationId: { $in: ids },
      ...Organization.workspaceFilter(),
    })
      .select("name slug clerkOrganizationId imageUrl")
      .lean();
    res.json({
      success: true,
      data: schools.map((o) => ({ ...o, id: o.clerkOrganizationId })),
    });
  } catch (error) {
    next(error);
  }
};
