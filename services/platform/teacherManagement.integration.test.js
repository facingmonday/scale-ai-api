const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const { clerkClient } = require("@clerk/express");
const { setupTestDb, teardownTestDb } = require("../../test/helpers/db");
const {
  createMember,
  createOrganization,
  createClassroom,
} = require("../../test/helpers/factories");
const { addSeats } = require("../licensing/seatCredit.service");
const Credit = require("../licensing/seatCredit.model");
const Pool = require("../licensing/seatPool.model");
const Reservation = require("../licensing/orgSeatReservation.model");
const Enrollment = require("../enrollment/enrollment.model");
const { Event } = require("./access");

test("Teacher Management uses live school memberships and audited, scoped balances", async (t) => {
  await setupTestDb({ replicaSet: true });
  t.after(teardownTestDb);
  const admin = "user_operator",
    workspace = "semester";
  for (const [key, value] of Object.entries({
    SCALE_PLATFORM_ADMIN_USER_IDS: admin,
    SCALE_WORKSPACE_ID: workspace,
  })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const make = (code, fundingMode) =>
    createOrganization({
      name: code,
      clerkOrganizationId: "org_" + code,
      fundingMode,
      privateMetadata: { scaleWorkspace: workspace },
    });
  const a = await make("north", "professor"),
    b = await make("south", "shared");
  const archived = await createOrganization();
  await createMember({ clerkUserId: admin });
  const teacher = await createMember({ clerkUserId: "user_teacher" });
  const student = await createMember({ clerkUserId: "user_student" });
  const classroom = await createClassroom(a._id, {
    ownership: teacher._id,
    fundingMode: "professor",
  });
  await Enrollment.enrollUser(classroom.id, teacher._id, "admin", a._id, admin);
  const membership = (school, person) => ({
    organization: { id: school.clerkOrganizationId },
    id: "mem_" + person.id + school.id,
    publicUserData: {
      userId: person.clerkUserId,
      firstName: "Alex",
      identifier: "alex@north.test",
    },
    privateMetadata:
      person === teacher
        ? { scaleTeacherOrganization: school.clerkOrganizationId }
        : {},
    createdAt: Date.now(),
    updatedAt: Date.now(),
    role: "org:member",
  });
  const members = [
    membership(a, teacher),
    membership(b, teacher),
    membership(a, student),
  ];
  const orgs = Object.getPrototypeOf(clerkClient.organizations);
  t.mock.method(
    Object.getPrototypeOf(clerkClient.users),
    "getUser",
    async (id) => ({ id, twoFactorEnabled: true }),
  );
  t.mock.method(
    orgs,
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
  const updates = t.mock.method(
    orgs,
    "updateOrganizationMembershipMetadata",
    async ({ organizationId, userId, privateMetadata }) => {
      const entry = members.find(
        (m) =>
          m.organization.id === organizationId &&
          m.publicUserData.userId === userId,
      );
      Object.assign(entry.privateMetadata, privateMetadata);
      return entry;
    },
  );
  const removed = t.mock.method(
    orgs,
    "deleteOrganizationMembership",
    async () => ({}),
  );
  const invites = [
    {
      id: "unrelated",
      emailAddress: "private@example.test",
      organizationId: a.clerkOrganizationId,
      role: "org:member",
      status: "pending",
      privateMetadata: {},
    },
  ];
  t.mock.method(
    orgs,
    "getOrganizationInvitationList",
    async ({ organizationId }) => {
      const data = invites.filter((i) => i.organizationId === organizationId);
      return { data, totalCount: data.length };
    },
  );
  const send = t.mock.method(
    orgs,
    "createOrganizationInvitation",
    async (spec) => {
      const item = { ...spec, status: "pending", id: "inv_" + invites.length };
      invites.push(item);
      return item;
    },
  );
  t.mock.method(
    orgs,
    "revokeOrganizationInvitation",
    async ({ invitationId }) => {
      invites.find((i) => i.id === invitationId).status = "revoked";
    },
  );
  const app = express();
  app.use(express.json(), (req, res, next) => {
    req.auth = () => ({
      tokenType: "session_token",
      isAuthenticated: true,
      userId: req.get("actor") || admin,
      orgId: req.get("school") || a.clerkOrganizationId,
      sessionClaims: { fva: [1, req.get("no-mfa") ? -1 : 1] },
    });
    next();
  });
  app.use("/platform", require("./index"));
  app.use("/class", require("../classroom"));
  const api = request(app);
  const root = "/platform/organizations/";
  const school = root + a.id;
  const invitePath = school + "/invitations";
  const list = "/platform/teachers";
  const target = school + "/teachers/" + teacher.id;
  const credits = school + "/credits";
  const asTeacher = () => api.get("/class").set("actor", teacher.clerkUserId);

  await t.test(
    "directory excludes students, archives and unrelated invitations and requires MFA",
    async () => {
      await api.get(list).set("actor", teacher.clerkUserId).expect(403);
      await api.get(list).set("no-mfa", "yes").expect(403);
      await api.get(root + archived.id + "/credits").expect(404);
      const summary = (await api.get(root).expect(200)).body.data;
      assert.deepEqual(
        summary.map((s) => s.teacherIds),
        [[teacher.id], [teacher.id]],
      );
      const response = await api.get(list).expect(200);
      assert.match(response.headers["cache-control"], /no-store/);
      const schools = response.body.data;
      assert.equal(schools.length, 2);
      assert.equal(schools[0].teachers.length, 1);
      assert.equal(schools[0].teachers[0].owned, 1);
      assert.deepEqual(schools[0].pending, []);
      assert.equal(schools[1].teachers[0]._id, teacher.id);
      assert.ok(!JSON.stringify(schools).includes("privateMetadata"));
    },
  );

  await t.test(
    "only pending teacher invitations for the selected school are managed",
    async () => {
      await api
        .post(invitePath)
        .set("actor", teacher.clerkUserId)
        .send({ email: "no@example.test" })
        .expect(403);
      await api.post(invitePath).send({ email: "Alex@north.test" }).expect(409);
      await api.post(invitePath).send({ email: "New@north.test" }).expect(200);
      await api.post(invitePath).send({ email: "new@north.test" }).expect(409);
      assert.equal(send.mock.callCount(), 1);
      const pending = (await api.get(list)).body.data[0].pending;
      assert.deepEqual(pending, [
        { id: "inv_1", emailAddress: "new@north.test" },
      ]);
      await api.delete(invitePath + "/unrelated").expect(404);
      await api.delete(root + b.id + "/invitations/inv_1").expect(404);
      await api.delete(invitePath + "/inv_1?resend=true").expect(200);
      assert.equal(send.mock.callCount(), 2);
      assert.equal(
        invites[2].privateMetadata.scaleTeacherOrganization,
        a.clerkOrganizationId,
      );
      await api.delete(invitePath + "/inv_1").expect(404);
      await api.delete(invitePath + "/inv_2").expect(200);
      assert.deepEqual((await api.get(list)).body.data[0].pending, []);
    },
  );

  await t.test(
    "suspending an owner preserves assignments and access elsewhere, with no student promotion",
    async () => {
      await api
        .patch(target)
        .set("actor", teacher.clerkUserId)
        .send({ suspended: true })
        .expect(403);
      await api
        .patch(school + "/teachers/" + student.id)
        .send({ suspended: false })
        .expect(403);
      await api.patch(target).send({ suspended: true }).expect(200);
      await api.patch(target).send({ suspended: true }).expect(200);
      assert.equal(updates.mock.callCount(), 1);
      assert.deepEqual(updates.mock.calls[0].arguments[0].privateMetadata, {
        scaleTeacherSuspended: true,
      });
      await asTeacher().expect(403);
      await asTeacher().set("school", b.clerkOrganizationId).expect(200);
      await assert.rejects(
        Enrollment.ensureJoin({
          member: teacher,
          orgId: a.clerkOrganizationId,
          clerkUserId: teacher.clerkUserId,
          classroomId: classroom.id,
        }),
        { statusCode: 403 },
      );
      const rows = (await api.get(list)).body.data;
      assert.equal(rows[0].teachers[0].suspended, true);
      assert.equal(rows[1].teachers[0].suspended, false);
      await api.get(credits + "?teacherId=" + student.id).expect(403);
      await api.get(credits + "?teacherId=" + teacher.id).expect(200);
      await api
        .post(credits)
        .send({ teacherId: teacher.id, quantity: 2, referenceId: "blocked" })
        .expect(403);
      await api.delete(target).expect(409);
      assert.equal(removed.mock.callCount(), 0);
      await api.patch(target).send({ suspended: false }).expect(200);
      assert.equal(
        (await asTeacher().expect(200)).body.data[0]._id,
        classroom.id,
      );
      await api.delete(root + b.id + "/teachers/" + teacher.id).expect(200);
      assert.deepEqual(removed.mock.calls[0].arguments[0], {
        organizationId: b.clerkOrganizationId,
        userId: teacher.clerkUserId,
      });
      assert.ok(
        await Event.exists({
          actor: admin,
          organization: a._id,
          target: teacher.id,
          action: "PATCH " + target,
          status: 200,
        }),
      );
    },
  );

  await t.test(
    "grant history protects purchased and reserved seats and concurrent reversals debit once",
    async () => {
      const grant = {
        teacherId: teacher.id,
        quantity: 4,
        referenceId: "spring",
      };
      const history = credits + "?teacherId=" + teacher.id;
      await api.post(credits).send(grant).expect(200);
      assert.equal(
        (await api.post(credits).send(grant)).body.data.duplicate,
        true,
      );
      const data = (await api.get(history).expect(200)).body.data;
      assert.equal(data.balance.floatingAvailable, 4);
      assert.equal(data.history.length, 1);
      const deletePath = credits + "/" + data.history[0]._id;
      const reservation = await Reservation.createReservation({
        organization: a,
        teacherId: teacher._id,
        email: "reserved@north.test",
        createdBy: admin,
      });
      assert.equal(
        (await api.get(list)).body.data[0].pools[0].floatingAvailable,
        3,
      );
      await api.delete(deletePath).expect(409);
      await Reservation.deleteOne({ _id: reservation._id });
      await Pool.updateOne(
        { _id: data.balance.poolId },
        { $set: { usedSeats: 1 } },
      );
      await api.delete(deletePath).expect(409);
      const paid = await addSeats({
        organizationId: a._id,
        teacherId: teacher._id,
        quantity: 2,
        source: "stripe",
        actor: "stripe_webhook",
        referenceId: "cs_payment",
      });
      await api.delete(credits + "/" + paid.credit.id).expect(404);
      await api
        .delete(root + b.id + "/credits/" + data.history[0]._id)
        .expect(404);
      await api.delete(deletePath).set("no-mfa", "yes").expect(403);
      const results = await Promise.all([
        api.delete(deletePath).expect(200),
        api.delete(deletePath).expect(200),
      ]);
      assert.equal(results.filter((r) => r.body.data.duplicate).length, 1);
      await api.post(credits).send(grant).expect(409);
      const after = (await api.get(history)).body.data;
      assert.equal(after.balance.totalSeats, 2);
      assert.equal(after.balance.usedSeats, 1);
      assert.equal(after.history.length, 1);
      assert.ok(after.history[0].reversedAt);
      assert.equal(
        (await Credit.findById(after.history[0]._id)).reversedBy,
        admin,
      );
    },
  );
});
