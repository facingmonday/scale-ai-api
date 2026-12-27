const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const { clerkClient } = require("@clerk/express");
const { setupTestDb, teardownTestDb } = require("../../test/helpers/db");
const {
  createOrganization,
  createMember,
  createClassroom,
} = require("../../test/helpers/factories");
const { manageTeacher } = require("../../scripts/invite-teacher");
const { hasTeacherAccess } = require("./teacherAccess");
const ClassroomTemplate = require("../classroomTemplate/classroomTemplate.model");
const Enrollment = require("../enrollment/enrollment.model");
const SeatClaim = require("../licensing/seatClaim.model");
const Member = require("../members/member.model");

const org = "org_test";
const user = "user_teacher";
const membership = {
  id: "mem_teacher",
  role: "org:member",
  organization: { id: org },
  publicUserData: { userId: user },
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

test("a new teacher needs an accepted, server-marked teacher membership in the invited organization", async () => {
  let invitation;
  const clerk = {
    createOrganizationInvitation: async (data) => {
      invitation = data;
    },
  };
  const args = { org, email: "Teacher@example.test" };
  await manageTeacher(clerk, args);
  assert.equal(invitation, undefined);
  await manageTeacher(clerk, { ...args, apply: true });
  assert.equal(invitation.role, "org:member");
  assert.equal(invitation.organizationId, org);
  assert.equal(invitation.emailAddress, "teacher@example.test");
  const accepted = {
    ...membership,
    privateMetadata: invitation.privateMetadata,
  };
  assert.equal(hasTeacherAccess(accepted, org), true);
  assert.equal(hasTeacherAccess(invitation, org), false);
  assert.equal(hasTeacherAccess(accepted, "org_other"), false);
  assert.equal(
    hasTeacherAccess({ ...accepted, role: "org:admin" }, org),
    false,
  );
  assert.equal(
    hasTeacherAccess(
      { ...membership, publicMetadata: invitation.privateMetadata },
      org,
    ),
    false,
  );
  assert.equal(
    hasTeacherAccess(
      {
        ...membership,
        privateMetadata: { scaleTeacherOrganization: "org_other" },
      },
      org,
    ),
    false,
  );
});

test("spring schools isolate teaching, support sessions and funding", async (t) => {
  await setupTestDb({ replicaSet: true });
  t.after(teardownTestDb);
  const Classroom = require("../classroom/classroom.model");
  const SeatPool = require("../licensing/seatPool.model");
  const { Event } = require("../platform/access");
  const { addSeats } = require("../licensing/seatCredit.service");
  const admin = "user_support";
  const env = {
    SCALE_PLATFORM_ADMIN_USER_IDS: admin,
    SCALE_WORKSPACE_ID: "spring-test",
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const meta = { scaleWorkspace: "spring-test" };
  const school = await createOrganization({
    clerkOrganizationId: org,
    privateMetadata: meta,
    fundingMode: "professor",
  });
  const other = await createOrganization({ privateMetadata: meta });
  const archived = await createOrganization();
  const owner = await createMember({ clerkUserId: user });
  const partner = await createMember();
  const outsider = await createMember();
  const learner = await createMember();
  const support = await createMember({ clerkUserId: admin });
  const members = [owner, partner, outsider, learner].map((m) => {
    const key = m === outsider ? other.clerkOrganizationId : org;
    return {
      ...membership,
      id: "mem_" + m.id,
      organization: { id: key },
      publicUserData: { userId: m.clerkUserId, identifier: m.email },
      privateMetadata: m === learner ? {} : { scaleTeacherOrganization: key },
    };
  });
  t.mock.method(
    Object.getPrototypeOf(clerkClient.users),
    "getUser",
    async (id) => ({ id, twoFactorEnabled: true }),
  );
  t.mock.method(
    Object.getPrototypeOf(clerkClient.organizations),
    "getOrganizationMembershipList",
    async ({ organizationId, userId }) => {
      const data = members.filter(
        (m) =>
          m.organization.id === organizationId &&
          (!userId || userId.includes(m.publicUserData.userId)),
      );
      return { data, totalCount: data.length };
    },
  );
  t.mock.method(
    Object.getPrototypeOf(clerkClient.organizations),
    "getOrganizationInvitationList",
    async () => ({ data: [], totalCount: 0 }),
  );
  const app = express();
  app.use(express.json(), (req, res, next) => {
    const userId = req.get("who");
    req.auth = () => ({
      isAuthenticated: true,
      tokenType: "session_token",
      userId,
      orgId: userId === admin ? undefined : org,
      orgRole: "org:member",
      sessionClaims: { fva: [1, req.get("single") ? -1 : 2] },
    });
    next();
  });
  app.use("/platform", require("../platform"));
  app.use("/class/:classroomId/gradebook", require("../grading"));
  app.use("/class", require("../classroom"));
  app.use("/auth", require("../auth"));
  app.use("/licensing", require("../licensing"));
  const call = (actor, method, url) =>
    request(app)[method](url).set("who", actor.clerkUserId);
  const room = await createClassroom(school._id, {
    ownership: owner._id,
    fundingMode: "professor",
  });
  const privateRoom = await createClassroom(school._id, {
    ownership: partner._id,
    fundingMode: "professor",
  });
  for (const r of [room, privateRoom])
    await Enrollment.enrollUser(r._id, r.ownership, "admin", school._id, user);
  const staff = "/class/" + room.id + "/teachers";
  const orgPath = "/platform/organizations/" + school.id;
  const scope = {
    "X-Platform-Organization": school.id,
    "X-Platform-Classroom": room.id,
  };

  await t.test(
    "only the owner can grant and remove same-school assignments",
    async () => {
      const list = await call(owner, "get", "/class").expect(200);
      assert.deepEqual(
        list.body.data.map((r) => r._id),
        [room.id],
      );
      await call(learner, "get", staff).expect(403);
      await call(
        partner,
        "get",
        "/class/" + room.id + "/gradebook/settings",
      ).expect(403);
      await call(partner, "get", staff).expect(403);
      await assert.rejects(
        Enrollment.ensureJoin({
          clerkUserId: partner.clerkUserId,
          orgId: org,
          classroomId: room.id,
          member: partner,
          joinSource: "invite_link",
        }),
        { statusCode: 403 },
      );
      for (const denied of [learner, outsider])
        await call(owner, "put", staff + "/" + denied.id)
          .send({})
          .expect(403);
      const roster = await call(owner, "get", staff).expect(200);
      assert.equal(roster.body.data.teachers.length, 2);
      await call(owner, "put", staff + "/" + partner.id)
        .send({ owner: true })
        .expect(403);
      await call(owner, "put", staff + "/" + partner.id)
        .send({})
        .expect(200);
      assert.equal(
        (await call(partner, "get", "/class").expect(200)).body.data.length,
        2,
      );
      await call(partner, "get", staff).expect(403);
      const clear = t.mock.method(
        Member,
        "clearActiveClassroomForAll",
        async () => {},
      );
      await call(partner, "delete", "/class/" + room.id).expect(403);
      assert.equal(clear.mock.callCount(), 0);
      clear.mock.restore();
      await call(owner, "delete", staff + "/" + partner.id).expect(200);
      await assert.rejects(
        Classroom.validateAdminAccess(room.id, partner.clerkUserId, school.id),
        { statusCode: 403 },
      );
      await call(owner, "put", staff + "/" + partner.id)
        .send({})
        .expect(200);
    },
  );

  await t.test(
    "an MFA-verified administrator can open a class without joining it",
    async () => {
      await call(owner, "get", orgPath).expect(403);
      await call(owner, "get", "/auth/me").set(scope).expect(403);
      await call(support, "get", orgPath).set("single", "1").expect(403);
      await call(support, "get", "/auth/me")
        .set("X-Platform-Organization", archived.id)
        .expect(404);
      await call(support, "get", "/auth/me")
        .set(scope)
        .set("X-Platform-Organization", other.id)
        .expect(404);
      const overview = await call(
        support,
        "get",
        "/platform/organizations",
      ).expect(200);
      assert.equal(overview.body.data.length, 2);
      await call(support, "get", orgPath).expect(200);
      const response = await call(support, "get", "/auth/me")
        .set(scope)
        .expect(200);
      assert.equal(response.body.user._id, support.id);
      assert.equal(response.body.activeClassroom._id, room.id);
      assert.equal(response.body.userRole, "org:admin");
      assert.equal(response.body.platformAdmin, true);
      await call(support, "get", "/class/" + room.id + "/lifecycle")
        .set(scope)
        .expect(200);
      await call(support, "put", "/class/" + room.id + "/gradebook/settings")
        .set(scope)
        .send({ defaultChallengePoints: 14 })
        .expect(200);
      const graded = await Classroom.findById(room.id).select(
        "+gradingSettings",
      );
      assert.equal(graded.gradingSettings.defaultChallengePoints, 14);
      assert.equal(graded.updatedBy, admin);
      assert.equal(await Enrollment.countDocuments({ userId: support._id }), 0);
      await assert.rejects(
        Classroom.validateAdminAccess(room.id, admin, school.id),
        { statusCode: 403 },
      );
      assert.ok(
        await Event.exists({
          actor: admin,
          organization: school._id,
          classroomId: room._id,
          action: "GET /auth/me",
          status: 200,
        }),
      );
    },
  );

  await t.test(
    "only SCALE starters and personal templates appear during classroom creation",
    async () => {
      await ClassroomTemplate.ensureAllGlobalTemplates();
      const starter = await ClassroomTemplate.copyGlobalToOrganization(
        school.id,
        user,
      );
      const custom = await ClassroomTemplate.create({
        organization: school.id,
        key: "owner-only",
        label: "Private",
        createdBy: user,
        updatedBy: user,
        payload: starter.payload,
      });
      const visible = await ClassroomTemplate.find({
        organization: school.id,
        ...ClassroomTemplate.visibleTo(partner.clerkUserId),
      });
      assert.ok(visible.some((t) => t.id === starter.id));
      assert.ok(!visible.some((t) => t.id === custom.id));
      await call(partner, "post", "/class")
        .send({ templateId: custom.id, name: "Forbidden" })
        .expect(400);
    },
  );

  await t.test(
    "changing the default preserves existing classes and private professor balances",
    async () => {
      await call(support, "patch", orgPath)
        .send({ name: school.name, fundingMode: "student" })
        .expect(200);
      assert.equal(
        (await Classroom.findById(room.id)).fundingMode,
        "professor",
      );
      assert.equal(
        (await school.constructor.findById(school.id)).fundingMode,
        "student",
      );
      const created = await call(support, "post", "/class")
        .set("X-Platform-Organization", school.id)
        .send({
          ownerId: owner.id,
          name: "New spring class",
          fundingMode: "shared",
        })
        .expect(201);
      assert.equal(created.body.data.fundingMode, "student");
      assert.equal(created.body.data.ownership, owner.id);
      assert.equal(created.body.data.createdBy, admin);
      const grant = { quantity: 1, teacherId: owner.id, referenceId: "start" };
      await call(support, "post", orgPath + "/credits")
        .send(grant)
        .expect(200);
      await call(support, "post", orgPath + "/credits")
        .send(grant)
        .expect(200);
      await call(support, "post", orgPath + "/credits")
        .send({ ...grant, teacherId: partner.id })
        .expect(409);
      await addSeats({
        organizationId: school.id,
        quantity: 3,
        teacherId: partner.id,
        source: "platform",
        referenceId: "other",
        actor: admin,
      });
      const summary = await call(partner, "get", "/licensing/summary")
        .set("X-Billing-Mode", "professor")
        .set("X-Billing-Teacher", owner.id)
        .expect(200);
      assert.equal(summary.body.data.orgSeatSummary.totalSeats, 3);
      const join = (classroom, member) =>
        SeatClaim.claimSeatOrRequireCheckout({
          classroom,
          organization: school,
          member,
          clerkUserId: member.clerkUserId,
          studentEmail: member.email,
        });
      const first = await join(room, learner);
      const pool = await SeatPool.findById(first.claim.seatPoolId);
      assert.equal(String(pool.teacherId), owner.id);
      assert.equal(pool.usedSeats, 1);
      await assert.rejects(join(room, await createMember()), {
        code: "PAYMENT_REQUIRED",
      });
      const studentRoom = await createClassroom(school._id, {
        ownership: partner._id,
        fundingMode: "student",
      });
      await assert.rejects(join(studentRoom, learner), {
        code: "PAYMENT_REQUIRED",
      });
      await call(support, "put", staff + "/" + partner.id)
        .set(scope)
        .send({ owner: true })
        .expect(200);
      await SeatClaim.releaseSeatOnRemoval({
        classroomId: room.id,
        userId: learner.id,
        organizationId: school.id,
        updatedBy: admin,
      });
      assert.equal((await SeatPool.findById(pool._id)).usedSeats, 0);
      const reassigned = await join(
        await Classroom.findById(room.id),
        await createMember(),
      );
      assert.equal(
        String(
          (await SeatPool.findById(reassigned.claim.seatPoolId)).teacherId,
        ),
        partner.id,
      );
    },
  );

  await t.test(
    "a new school has no creator privileges and invitations carry private approval",
    async () => {
      const clerk = Object.getPrototypeOf(clerkClient.organizations);
      const created = t.mock.method(
        clerk,
        "createOrganization",
        async (data) => ({ ...data, id: "org_private" }),
      );
      const invitation = t.mock.method(
        clerk,
        "createOrganizationInvitation",
        async (data) => data,
      );
      const response = await call(support, "post", "/platform/organizations")
        .send({ name: "South Campus", fundingMode: "shared" })
        .expect(200);
      const input = created.mock.calls[0].arguments[0];
      assert.equal(input.createdBy, undefined);
      assert.equal(input.publicMetadata.public, false);
      assert.equal(input.privateMetadata.scaleWorkspace, "spring-test");
      assert.equal(input.slug, undefined);
      assert.equal(input.privateMetadata.scaleSchoolSlug, "south-campus-spring-test");
      assert.equal(response.body.data.slug, "south-campus-spring-test");
      await call(
        support,
        "post",
        "/platform/organizations/" + response.body.data._id + "/invitations",
      )
        .send({ email: "faculty@example.edu" })
        .expect(200);
      assert.deepEqual(invitation.mock.calls[0].arguments[0], {
        emailAddress: "faculty@example.edu",
        role: "org:member",
        organizationId: "org_private",
        privateMetadata: { scaleTeacherOrganization: "org_private" },
      });
    },
  );

  await t.test(
    "a late checkout stays with its original balance and archived checkouts are ignored",
    async () => {
      const {
        processCheckoutSessionCompleted,
      } = require("../stripe/stripe.webhook.service");
      const metadata = {
        type: "org_seats",
        teacherId: partner.id,
        organizationId: school.id,
        purchaserUserId: support.id,
        quantity: "3",
      };
      const session = { id: "cs_old", payment_status: "paid", metadata };
      assert.deepEqual(await processCheckoutSessionCompleted(session), {
        ignored: true,
      });
      const before = await SeatPool.getOrgSeatAvailability(
        school.id,
        partner.id,
      );
      const current = {
        ...session,
        id: "cs_spring",
        metadata: { ...metadata, scaleWorkspace: "spring-test" },
      };
      await processCheckoutSessionCompleted(current);
      await processCheckoutSessionCompleted(current);
      const after = await SeatPool.getOrgSeatAvailability(
        school.id,
        partner.id,
      );
      assert.equal(after.totalSeats, before.totalSeats + 3);
      assert.equal(
        (await SeatPool.getOrgSeatAvailability(school.id)).totalSeats,
        0,
      );
    },
  );

  await t.test(
    "any approved teacher can manage shared reservations, and students cannot",
    async () => {
      await call(support, "patch", orgPath)
        .send({ name: school.name, fundingMode: "shared" })
        .expect(200);
      await call(support, "post", orgPath + "/credits")
        .send({ referenceId: "school", quantity: 5 })
        .expect(200);
      const url = "/licensing/seat-reservations";
      await call(learner, "get", url).expect(403);
      const saved = await call(owner, "post", url)
        .send({ email: "reserved@example.edu" })
        .expect(201);
      assert.equal(
        (await call(partner, "get", url).expect(200)).body.data.length,
        1,
      );
      assert.equal(
        (
          await call(support, "get", url)
            .set(scope)
            .set("X-Billing-Mode", "shared")
            .expect(200)
        ).body.data.length,
        1,
      );
      await call(partner, "delete", url + "/" + saved.body.data._id).expect(
        200,
      );
      assert.equal(
        (await call(owner, "get", url).expect(200)).body.data.length,
        0,
      );
      await call(support, "delete", orgPath + "/teachers/" + partner.id).expect(
        409,
      );
    },
  );
});
