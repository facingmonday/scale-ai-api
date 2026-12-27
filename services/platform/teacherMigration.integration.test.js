const test = require("node:test");
const assert = require("node:assert/strict");
const {
  snapshot,
  migrateConfiguredTeachers,
  migrate,
} = require("./teacherMigration");
const { hasTeacherAccess } = require("../organizations/teacherAccess");
const { setupTestDb, teardownTestDb } = require("../../test/helpers/db");
const { clerkClient } = require("@clerk/express");
const Organization = require("../organizations/organization.model");

function fixture() {
  const orgs = [
    { id: "org_north", name: "North" },
    { id: "org_south", name: "South" },
    {
      id: "org_other",
      name: "Other",
      privateMetadata: { scaleWorkspace: "other" },
    },
  ];
  const members = [];
  function add(
    organizationId,
    userId,
    role = "org:admin",
    privateMetadata = {},
  ) {
    const record = {
      id: "mem_" + members.length,
      organization: { id: organizationId },
      publicUserData: { userId },
      role,
      privateMetadata,
    };
    members.push(record);
    return record;
  }
  const page = (items, offset) => ({
    data: items.slice(offset, offset + 2),
    totalCount: items.length,
  });
  add("org_north", "student", "org:member");
  add("org_north", "suspended", "org:member", {
    scaleTeacherOrganization: "org_north",
    scaleTeacherSuspended: true,
  });
  add("org_north", "teacher");
  add("org_south", "teacher");
  add("org_south", "marked", "org:member", {
    scaleTeacherOrganization: "org_south",
  });
  add("org_other", "outsider");
  const api = {
    getOrganizationList: async ({ offset }) => page(orgs, offset),
    getOrganizationMembershipList: async ({ organizationId, userId, offset }) =>
      page(
        members.filter(
          (m) =>
            m.organization.id === organizationId &&
            (!userId || userId.includes(m.publicUserData.userId)),
        ),
        offset,
      ),
    createOrganization: async (data) => {
      assert.equal(data.slug, undefined);
      assert.ok(data.privateMetadata.scaleSchoolSlug);
      const org = { ...data, id: "org_new" + orgs.length };
      orgs.push(org);
      return org;
    },
    createOrganizationMembership: async ({ organizationId, userId, role }) =>
      add(organizationId, userId, role),
    updateOrganizationMembershipMetadata: async ({
      organizationId,
      userId,
      privateMetadata,
    }) =>
      Object.assign(
        members.find(
          (m) =>
            m.organization.id === organizationId &&
            m.publicUserData.userId === userId,
        ).privateMetadata,
        privateMetadata,
      ),
  };
  return { api, orgs, members, add };
}
test("legacy snapshot includes only approved live school relationships across pages", async () => {
  const { api } = fixture();
  const plan = await snapshot(api, "spring", "newdb");
  assert.deepEqual(
    plan.schools.map((s) => [s.source, s.members.map((m) => m.userId)]),
    [
      ["org_north", ["teacher"]],
      ["org_south", ["teacher", "marked"]],
    ],
  );
  for (const [workspace, database] of [
    ["other", "newdb"],
    ["spring", "old"],
  ])
    await assert.rejects(
      migrate({ api, plan, workspace, database }),
      /target mismatch/,
    );
});
test("staged migration resumes, retains two schools, and never regrants removals", async (t) => {
  const db = await setupTestDb();
  t.after(teardownTestDb);
  const { api, orgs, members, add } = fixture();
  const plan = await snapshot(api, "spring", db.name);
  const old = { ...process.env };
  process.env.SCALE_TEACHER_MIGRATION = JSON.stringify(plan);
  process.env.SCALE_WORKSPACE_ID = "spring";
  t.after(() => {
    for (const key of ["SCALE_WORKSPACE_ID", "SCALE_TEACHER_MIGRATION"])
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
  });
  members.find(
    (m) => m.publicUserData.userId === "marked",
  ).privateMetadata.scaleTeacherSuspended = true;
  add("org_north", "newadmin");
  let failed = false;
  const update = api.updateOrganizationMembershipMetadata;
  api.updateOrganizationMembershipMetadata = async (args) => {
    if (!failed) {
      failed = true;
      throw Error("interruption");
    }
    return update(args);
  };
  const proto = Object.getPrototypeOf(clerkClient.organizations);
  for (const [name, method] of Object.entries(api))
    t.mock.method(proto, name, method);
  const invite = t.mock.method(
    proto,
    "createOrganizationInvitation",
    async () => {
      throw Error("unexpected invitation");
    },
  );
  await assert.rejects(migrateConfiguredTeachers(db), /interruption/);
  await migrateConfiguredTeachers(db);
  const targets = members.filter((m) =>
    m.organization.id.startsWith("org_new"),
  );
  assert.equal(targets.length, 2);
  assert.ok(
    targets.every(
      (m) =>
        m.publicUserData.userId === "teacher" &&
        hasTeacherAccess(m, m.organization.id),
    ),
  );
  assert.equal(orgs.length, 5);
  assert.equal(
    await Organization.countDocuments(Organization.workspaceFilter()),
    2,
  );
  assert.equal(
    await db
      .collection("teachermigrations")
      .countDocuments({ outcome: "source-inactive" }),
    1,
  );
  members.splice(members.indexOf(targets[0]), 1);
  targets[1].privateMetadata.scaleTeacherSuspended = true;
  await migrateConfiguredTeachers(db);
  assert.equal(
    members.filter((m) => m.organization.id.startsWith("org_new")).length,
    1,
  );
  assert.equal(hasTeacherAccess(targets[1], targets[1].organization.id), false);
  assert.equal(invite.mock.callCount(), 0);
});
