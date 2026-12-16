const test = require("node:test");
const assert = require("node:assert/strict");
const controller = require("./profile.controller");
const {
  setupTestDb,
  teardownTestDb,
  clearCollections,
} = require("../../test/helpers/db");
const {
  createOrganization,
  createClassroom,
  createMember,
  createEnrollment,
} = require("../../test/helpers/factories");

test("profile load returns the enrollment student ID before profile creation", async (t) => {
  await setupTestDb();
  t.after(async () => {
    await teardownTestDb();
  });
  await clearCollections();

  const org = await createOrganization();
  const classroom = await createClassroom(org._id);
  const member = await createMember();
  await createEnrollment({
    classroomId: classroom._id,
    userId: member._id,
    organizationId: org._id,
    overrides: { studentId: "S-FORM" },
  });

  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };

  await controller.getStore(
    {
      query: { classroomId: classroom._id.toString() },
      user: member,
      organization: org,
    },
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data, null);
  assert.equal(res.body.memberStudentId, "S-FORM");
  const req = {
    user: member,
    organization: org,
    clerkUser: { id: "student" },
    body: {
      classroomId: classroom._id,
      shopName: "Campus",
      storeDescription: "Coffee",
      startingCapital: 1,
    },
  };
  await controller.createStore(req, res);
  assert.equal(res.statusCode, 400);
  delete req.body.startingCapital;
  const Template = require("../classroomTemplate/classroomTemplate.model");
  const template = await Template.ensureGlobalDefaultTemplate();
  await template.applyToClassroom({
    classroomId: classroom._id,
    organizationId: org._id,
    clerkUserId: "teacher",
  });
  await controller.createStore(req, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.data.studentId, "S-FORM");
  assert.equal(res.body.data.shopName, "Campus");
  req.body = { classroomId: classroom._id, variables: { cashAfter: 999999 } };
  await controller.updateStore(req, res);
  assert.equal(res.statusCode, 400);
});
