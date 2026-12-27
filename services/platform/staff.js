const { clerkClient } = require("@clerk/express");
const { isObjectIdOrHexString: valid } = require("mongoose");
const Member = require("../members/member.model");
const Enrollment = require("../enrollment/enrollment.model");
const Classroom = require("../classroom/classroom.model");
const {
  hasTeacherAccess,
  isTeacherMembership,
  isSuspendedTeacher,
} = require("../organizations/teacherAccess");

function fail(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}
function handle(action) {
  return async (req, res) => {
    try {
      const data = await action(req);
      res.set("Cache-Control", "private, no-store").json({ data });
    } catch (error) {
      const status =
        error.statusCode ||
        (error.code === 11000
          ? 409
          : error.name === "CastError" || error.name === "ValidationError"
            ? 400
            : [400, 404, 409, 422, 429].includes(error.status)
              ? error.status
              : 500);
      if (status >= 500)
        console.error("School operation failed", error.name, error.code);
      res.status(status).json({
        error:
          status >= 500
            ? "Unable to complete school operation."
            : error.code === 11000
              ? "This record already exists."
              : error.errors?.[0]?.message || error.message,
      });
    }
  };
}
async function pages(fetchPage) {
  const list = [];
  for (;;) {
    const { data, totalCount } = await fetchPage({
      offset: list.length,
      limit: 100,
    });
    list.push(...data);
    if (list.length >= totalCount) return list;
    if (!data.length) throw fail("Incomplete membership list.", 503);
  }
}
async function teacherMembership(org, id) {
  if (!valid(id)) throw fail("Select a teacher.");
  const teacher = await Member.findById(id);
  const key = org.clerkOrganizationId;
  const membership =
    teacher &&
    (await Member.getExistingClerkOrgMembership(key, teacher.clerkUserId));
  if (
    !teacher ||
    !isTeacherMembership(membership, key) ||
    membership.publicUserData?.userId !== teacher.clerkUserId
  )
    throw fail("An approved teacher at this school is required.", 403);
  return { teacher, membership };
}

async function approvedTeacher(org, id) {
  const { teacher, membership } = await teacherMembership(org, id);
  if (!hasTeacherAccess(membership, org.clerkOrganizationId))
    throw fail("Teacher access is suspended at this school.", 403);
  return teacher;
}

async function teachers(org, { includeSuspended = false } = {}) {
  const organizationId = org.clerkOrganizationId;
  const memberships = await pages((page) =>
    clerkClient.organizations.getOrganizationMembershipList({
      organizationId,
      ...page,
    }),
  );
  const eligible = includeSuspended ? isTeacherMembership : hasTeacherAccess;
  const approved = memberships.filter(
    (m) => eligible(m, organizationId) && m.publicUserData?.userId,
  );
  const users = await Member.find({
    clerkUserId: { $in: approved.map((m) => m.publicUserData.userId) },
  })
    .select("clerkUserId")
    .lean();
  const ids = new Map(users.map((u) => [u.clerkUserId, u._id]));
  const list = [];
  for (const membership of approved) {
    const { userId, firstName, lastName, identifier } =
      membership.publicUserData;
    let id = ids.get(userId);
    // A newly accepted invitation can precede the membership webhook.
    if (!id) {
      const user = await Member.findOneAndUpdate(
        { clerkUserId: userId },
        { $setOnInsert: { firstName, lastName, createdAt: new Date() } },
        { upsert: true, new: true },
      );
      await Member.syncOrgMembership(user, org, membership);
      id = user._id;
    }
    list.push({
      _id: id,
      name: [firstName, lastName].filter(Boolean).join(" ") || identifier,
      email: identifier,
      ...(includeSuspended && {
        suspended: isSuspendedTeacher(membership, organizationId),
      }),
    });
  }
  return list;
}
async function ownerRoom(req) {
  const room = await Classroom.findOne({
    _id: req.params.classroomId,
    organization: req.organization._id,
  });
  if (!room) throw fail("Classroom not found.", 404);
  if (!req.platform && (!req.isTeacher || !room.ownership.equals(req.user._id)))
    throw fail("Only the classroom owner can manage teachers.", 403);
  req.auditClassroom = room._id;
  return room;
}
async function listStaff(req) {
  const room = await ownerRoom(req);
  const assigned = await Enrollment.distinct("userId", {
    organization: room.organization,
    classroomId: room._id,
    role: "admin",
    isRemoved: false,
  });
  return {
    ownerId: room.ownership,
    assigned,
    teachers: await teachers(req.organization),
  };
}
async function changeStaff(req) {
  const room = await ownerRoom(req);
  const teacher = await approvedTeacher(req.organization, req.params.teacherId);
  const transfer = req.body?.owner === true;
  if (transfer && !req.platform)
    throw fail("Platform administrator required.", 403);
  req.auditTarget = String(teacher._id);
  const actor = req.clerkUser.id;
  const scope = {
    organization: room.organization,
    classroomId: room._id,
    userId: teacher._id,
  };
  await Classroom.db.transaction(async (session) => {
    // Serialize changes with other assignments and ownership transfers.
    const current = await Classroom.findOneAndUpdate(
      {
        _id: room._id,
        organization: room.organization,
        ownership: room.ownership,
      },
      { $set: { updatedBy: actor }, $inc: { __v: 1 } },
      { session, new: true },
    );
    if (!current) throw fail("Ownership changed. Refresh and retry.", 409);
    if (req.method === "DELETE") {
      if (teacher._id.equals(current.ownership))
        throw fail("Transfer ownership first.", 409);
      await Enrollment.updateOne(
        { ...scope, role: "admin", isRemoved: false },
        { $set: { isRemoved: true, removedAt: new Date(), updatedBy: actor } },
        { session },
      );
      return;
    }
    const existing = await Enrollment.findOne({
      ...scope,
      isRemoved: false,
    }).session(session);
    if (existing?.role === "member")
      throw fail("This teacher has a student enrollment.", 409);
    if (!existing)
      await Enrollment.create(
        [{ ...scope, role: "admin", createdBy: actor, updatedBy: actor }],
        { session },
      );
    if (transfer && !current.ownership.equals(teacher._id)) {
      await Enrollment.updateOne(
        {
          ...scope,
          userId: current.ownership,
          role: "admin",
          isRemoved: false,
        },
        { $set: { isRemoved: true, removedAt: new Date(), updatedBy: actor } },
        { session },
      );
      current.ownership = teacher._id;
      await current.save({ session });
    }
  });
  return { updated: true };
}
module.exports = {
  approvedTeacher,
  teacherMembership,
  teachers,
  pages,
  fail,
  handle,
  listStaff,
  changeStaff,
};
