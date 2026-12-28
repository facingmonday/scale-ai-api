const router = require("express").Router();
const { clerkClient, requireMemberAuth } = require("../../middleware/auth");
const { runAdmin, Event } = require("./access");
const {
  approvedTeacher,
  teacherMembership,
  teachers,
  handle,
  fail,
} = require("./staff");
const {
  directory,
  invitations,
  changeAccess,
  grants,
  reverseGrant,
} = require("./teacherManagement");
const { isObjectIdOrHexString: valid } = require("mongoose");
const Organization = require("../organizations/organization.model");
const Enrollment = require("../enrollment/enrollment.model");
const Classroom = require("../classroom/classroom.model");
const SeatPool = require("../licensing/seatPool.model");
const { addSeats } = require("../licensing/seatCredit.service");
const { manageTeacher } = require("../../scripts/invite-teacher");
const schoolFields = "_id name slug fundingMode clerkOrganizationId";
router.use(requireMemberAuth(), (req, res, next) => {
  req.organization = null;
  runAdmin(req, res, next);
});

const teaching = require("../teachingTools/settings");
function teachingSettings(path, level) {
  const settings = handle(async (req) => {
    const scope = { organization: req.organization?._id };
    if (level === "classroomAdmin") {
      const classroomId = req.params.room;
      if (!valid(classroomId) || !await Classroom.exists({ ...scope, _id: classroomId })) {
        throw fail("Classroom not found.", 404);
      }
      scope.classroomId = classroomId;
      req.auditClassroom = classroomId;
    }
    return req.method === "GET"
      ? teaching.read(scope, level)
      : teaching.save(scope, level, req.body, req.clerkUser.id);
  });
  router.get(path, settings);
  router.patch(path, settings);
}
teachingSettings("/teaching-tools", "platform");

router.get("/teachers", handle(directory));
router.get(
  "/organizations",
  handle(async () => {
    const schools = await Organization.find(Organization.workspaceFilter())
      .select(schoolFields)
      .sort({ name: 1 })
      .lean();
    return Promise.all(
      schools.map(async (org) => {
        const scope = { organization: org._id };
        const [rooms, students, staff, pools] = await Promise.all([
          Classroom.countDocuments(scope),
          Enrollment.countDocuments({
            ...scope,
            isRemoved: false,
            role: "member",
          }),
          teachers(org),
          SeatPool.find({
            ...scope,
            status: { $in: ["active", "manual"] },
            planKey: "org_seats",
          })
            .select("totalSeats usedSeats")
            .lean(),
        ]);
        return {
          ...org,
          rooms,
          students,
          teachers: staff.length,
          teacherIds: staff.map((teacher) => teacher._id),
          seats: pools.reduce((n, p) => n + p.totalSeats, 0),
          used: pools.reduce((n, p) => n + p.usedSeats, 0),
        };
      }),
    );
  }),
);
function settings(body) {
  const name = typeof body.name === "string" && body.name.trim();
  if (
    !name ||
    name.length > 150 ||
    !["shared", "professor", "student"].includes(body.fundingMode)
  )
    throw fail("Enter the school name and select a funding mode.");
  return { name, fundingMode: body.fundingMode };
}
router.post(
  "/organizations",
  handle(async (req) => {
    const input = settings(req.body);
    const slugify = require("slugify");
    const base = slugify(input.name, { lower: true, strict: true });
    const workspace = slugify(process.env.SCALE_WORKSPACE_ID || "", {
      lower: true,
      strict: true,
    });
    const slug = base && (workspace ? base + "-" + workspace : base);
    if (!slug) throw fail("Choose a name containing letters or numbers.");
    if (await Organization.exists({ slug }))
      throw fail("School already exists.", 409);
    const org = await clerkClient.organizations.createOrganization({
      name: input.name,
      maxAllowedMemberships: 0,
      publicMetadata: { public: false },
      privateMetadata: {
        scaleWorkspace: process.env.SCALE_WORKSPACE_ID || "local",
        // The Clerk instance may have custom organization slugs disabled.
        scaleSchoolSlug: slug,
      },
    });
    // The creation webhook can arrive before the API response.
    const school = await Organization.findOneAndUpdate(
      { clerkOrganizationId: org.id },
      {
        $set: {
          ...input,
          slug,
          privateMetadata: org.privateMetadata,
          publicMetadata: { public: false },
        },
      },
      { upsert: true, new: true, runValidators: true },
    ).select(schoolFields);
    req.auditOrganization = school._id;
    await require("../classroomTemplate/classroomTemplate.model").copyGlobalToOrganization(
      school._id,
      req.clerkUser.id,
    );
    return school;
  }),
);

router.use("/organizations/:id", async (req, res, next) => {
  try {
    if (!valid(req.params.id))
      return res.status(404).json({ error: "School not found." });
    const org = await Organization.findOne({
      _id: req.params.id,
      ...Organization.workspaceFilter(),
    });
    if (!org) return res.status(404).json({ error: "School not found." });
    req.organization = org;
    req.auditOrganization = org._id;
    next();
  } catch (error) {
    next(error);
  }
});
teachingSettings("/organizations/:id/teaching-tools", "organization");
teachingSettings("/organizations/:id/classrooms/:room/teaching-tools", "classroomAdmin");
router.patch(
  "/organizations/:id",
  handle(async (req) => {
    const input = settings(req.body);
    if (input.name !== req.organization.name)
      await clerkClient.organizations.updateOrganization(
        req.organization.clerkOrganizationId,
        { name: input.name },
      );
    return Organization.findByIdAndUpdate(
      req.organization._id,
      { $set: input },
      { new: true, runValidators: true },
    ).select(schoolFields);
  }),
);
router.get(
  "/organizations/:id",
  handle(async (req) => {
    const org = req.organization;
    const scope = { organization: org._id };
    const [staff, pending, rooms, counts, pools] = await Promise.all([
      teachers(org),
      invitations(org.clerkOrganizationId),
      Classroom.find(scope)
        .select("name ownership fundingMode isActive closesAt")
        .sort({ name: 1 })
        .lean(),
      Enrollment.aggregate([
        { $match: { ...scope, isRemoved: false, role: "member" } },
        { $group: { _id: "$classroomId", count: { $sum: 1 } } },
      ]),
      SeatPool.find({
        ...scope,
        planKey: "org_seats",
        status: { $in: ["active", "manual"] },
      })
        .select("teacherId totalSeats usedSeats")
        .lean(),
    ]);
    const totals = new Map(counts.map((c) => [String(c._id), c.count]));
    return {
      teachers: staff,
      pending,
      pools,
      rooms: rooms.map((r) => ({
        ...r,
        students: totals.get(String(r._id)) || 0,
      })),
    };
  }),
);
router.post(
  "/organizations/:id/invitations",
  handle(async (req) => {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
      throw fail("Enter a valid teacher email.");
    const organizationId = req.organization.clerkOrganizationId;
    const pending = await invitations(organizationId);
    if (pending.some((i) => i.emailAddress.toLowerCase() === email))
      throw fail(
        "An invitation is already pending. Resend it from Teacher Management.",
        409,
      );
    const staff = await teachers(req.organization, { includeSuspended: true });
    if (staff.some((t) => t.email?.toLowerCase() === email))
      throw fail(
        "This teacher is already on the school roster. Manage their existing access.",
        409,
      );
    return manageTeacher(clerkClient.organizations, {
      org: req.organization.clerkOrganizationId,
      email,
      apply: true,
    });
  }),
);
router.delete(
  "/organizations/:id/invitations/:invitationId",
  handle(async (req) => {
    const organizationId = req.organization.clerkOrganizationId;
    const invitationId = req.params.invitationId;
    const found = (await invitations(organizationId)).find(
      (i) => i.id === invitationId,
    );
    if (!found) throw fail("Invitation no longer pending.", 404);
    req.auditTarget = invitationId;
    await clerkClient.organizations.revokeOrganizationInvitation({
      organizationId,
      invitationId,
    });
    if (req.query.resend === "true") {
      try {
        await manageTeacher(clerkClient.organizations, {
          org: organizationId,
          email: found.emailAddress,
          apply: true,
        });
      } catch {
        throw fail(
          "The old invitation was canceled. Check pending invitations before sending another.",
          409,
        );
      }
    }
    return { revoked: true };
  }),
);
router.patch("/organizations/:id/teachers/:teacherId", handle(changeAccess));
router.delete(
  "/organizations/:id/teachers/:teacherId",
  handle(async (req) => {
    const org = req.organization;
    const { teacher } = await teacherMembership(org, req.params.teacherId);
    req.auditTarget = String(teacher._id);
    if (
      await Classroom.exists({ organization: org._id, ownership: teacher._id })
    )
      throw fail(
        "Transfer the teacher’s classrooms before revoking access.",
        409,
      );
    await clerkClient.organizations.deleteOrganizationMembership({
      organizationId: org.clerkOrganizationId,
      userId: teacher.clerkUserId,
    });
    await Enrollment.updateMany(
      {
        organization: org._id,
        userId: teacher._id,
        role: "admin",
        isRemoved: false,
      },
      {
        $set: {
          isRemoved: true,
          removedAt: new Date(),
          updatedBy: req.clerkUser.id,
        },
      },
    );
    teacher.removeOrganizationMembership(org);
    await teacher.save();
    return { revoked: true };
  }),
);
router.get("/organizations/:id/credits", handle(grants));
router.delete("/organizations/:id/credits/:creditId", handle(reverseGrant));
router.post(
  "/organizations/:id/credits",
  handle(async (req) => {
    const { quantity, teacherId } = req.body || {};
    if (teacherId != null && !valid(teacherId)) throw fail("Select a teacher.");
    const referenceId =
      typeof req.body?.referenceId === "string"
        ? req.body.referenceId.trim()
        : "";
    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      !referenceId ||
      typeof referenceId !== "string" ||
      referenceId.length > 100
    )
      throw fail("Provide the number of seats and a unique credit reference.");
    const org = req.organization;
    const filter = {
      organization: org._id,
      fundingMode: teacherId ? "professor" : "shared",
    };
    if (
      org.fundingMode !== filter.fundingMode &&
      !(await Classroom.exists(filter))
    )
      throw fail("This funding mode is not in use.", 409);
    if (teacherId) await approvedTeacher(org, teacherId);
    req.auditTarget = teacherId || "shared";
    const result = await addSeats({
      organizationId: org._id,
      teacherId: teacherId || null,
      quantity,
      referenceId,
      source: "platform",
      actor: req.clerkUser.id,
    });
    return { duplicate: result.duplicate, total: result.pool.totalSeats };
  }),
);
router.get(
  "/events",
  handle(async () => Event.find().sort({ at: -1 }).limit(150).lean()),
);
module.exports = router;
