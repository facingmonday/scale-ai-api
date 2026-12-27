const {
  hasTeacherAccess,
  isTeacherMembership,
} = require("../organizations/teacherAccess");

async function all(fetch) {
  const result = [];
  for (;;) {
    const { data, totalCount } = await fetch({
      limit: 100,
      offset: result.length,
    });
    result.push(...data);
    if (result.length === totalCount) return result;
    if (!data.length || result.length > totalCount)
      throw Error("Incomplete Clerk listing");
  }
}
function approved(m, orgId) {
  return (
    m.id &&
    m.organization?.id === orgId &&
    m.privateMetadata?.scaleTeacherSuspended !== true &&
    (m.role === "org:admin" || hasTeacherAccess(m, orgId))
  );
}
async function snapshot(api, workspace, database) {
  const schools = [];
  const orgs = await all((page) => api.getOrganizationList(page));
  for (const org of orgs) {
    if (org.privateMetadata?.scaleWorkspace) continue;
    const staff = await all((page) =>
      api.getOrganizationMembershipList({ organizationId: org.id, ...page }),
    );
    const members = staff
      .filter((m) => approved(m, org.id))
      .map((m) => ({ id: m.id, userId: m.publicUserData?.userId }));
    if (members.some((m) => !m.userId))
      throw Error("Unidentified teacher membership");
    if (members.length)
      schools.push({
        source: org.id,
        members: members.sort((a, b) => a.id.localeCompare(b.id)),
      });
  }
  return {
    workspace,
    database,
    schools: schools.sort((a, b) => a.source.localeCompare(b.source)),
  };
}

async function membership(api, organizationId, userId) {
  const found = await all((page) =>
    api.getOrganizationMembershipList({
      organizationId,
      userId: [userId],
      ...page,
    }),
  );
  return found.find(
    (m) =>
      m.organization?.id === organizationId &&
      m.publicUserData?.userId === userId,
  );
}

// Work only from an explicit deployment snapshot. Never import new administrators
// from a legacy school on login or during a subsequent restart.
async function migrate({ api, plan, workspace, database, ledger, saveSchool }) {
  if (
    !workspace ||
    !database ||
    plan.workspace !== workspace ||
    plan.database !== database ||
    !plan.schools?.length
  )
    throw Error("Teacher migration target mismatch");
  const pending = [];
  for (const school of plan.schools) {
    const members = [];
    for (const m of school.members) {
      if (!m.id || !m.userId || !school.source)
        throw Error("Invalid migration entry");
      const key = JSON.stringify([workspace, school.source, m.userId]);
      if (!(await ledger.findOne({ _id: key }))) members.push({ ...m, key });
    }
    if (members.length) pending.push({ ...school, members });
  }
  if (!pending.length) return 0;
  const organizations = await all((page) => api.getOrganizationList(page));
  // Check instance and all source mappings before granting anyone access.
  for (const school of pending) {
    const source = organizations.find((o) => o.id === school.source);
    if (!source || source.privateMetadata?.scaleWorkspace)
      throw Error("Missing or unexpected legacy school");
    const targets = organizations.filter(
      (o) =>
        o.privateMetadata?.scaleWorkspace === workspace &&
        o.privateMetadata?.scaleSourceOrganization === school.source,
    );
    if (targets.length > 1) throw Error("Duplicate migration target");
    school.name = source.name;
    school.target = targets[0];
    const base =
      require("slugify")(source.name, { lower: true, strict: true }) ||
      "school";
    school.slug =
      base + "-" + workspace + "-" + source.id.slice(4).toLowerCase();
    if (
      !school.target &&
      organizations.some(
        (o) => o.privateMetadata?.scaleSchoolSlug === school.slug,
      )
    )
      throw Error("School slug already in use");
  }
  let transferred = 0;
  for (const school of pending) {
    let target = school.target,
      saved = false;
    for (const entry of school.members) {
      const { userId, key } = entry;
      const source = await membership(api, school.source, userId);
      let outcome = "source-inactive";
      if (source?.id === entry.id && approved(source, school.source)) {
        if (!target)
          target = await api.createOrganization({
            name: school.name,
            maxAllowedMemberships: 0,
            publicMetadata: { public: false },
            privateMetadata: {
              scaleWorkspace: workspace,
              scaleSourceOrganization: school.source,
              scaleSchoolSlug: school.slug,
            },
          });
        if (
          !target.id ||
          target.id === school.source ||
          target.privateMetadata?.scaleWorkspace !== workspace ||
          target.privateMetadata?.scaleSourceOrganization !== school.source
        )
          throw Error("Unexpected target organization");
        if (!saved) {
          await saveSchool(target);
          saved = true;
        }
        const organizationId = target.id;
        const existing = await membership(api, organizationId, userId);
        if (existing?.privateMetadata?.scaleTeacherSuspended === true)
          outcome = "suspended";
        else {
          if (
            existing &&
            (existing.role !== "org:member" ||
              (existing.privateMetadata?.scaleTeacherOrganization &&
                !isTeacherMembership(existing, organizationId)))
          )
            throw Error("Conflicting school membership");
          if (!existing)
            await api.createOrganizationMembership({
              organizationId,
              userId,
              role: "org:member",
            });
          if (!hasTeacherAccess(existing, organizationId)) {
            await api.updateOrganizationMembershipMetadata({
              organizationId,
              userId,
              privateMetadata: { scaleTeacherOrganization: organizationId },
            });
          }
          if (
            !hasTeacherAccess(
              await membership(api, organizationId, userId),
              organizationId,
            )
          )
            throw Error("Could not verify teacher membership");
          outcome = "retained";
          transferred++;
        }
      }
      // A completed entry must never undo a later suspension or revocation.
      await ledger.updateOne(
        { _id: key },
        {
          $setOnInsert: {
            sourceMembership: entry.id,
            target: target?.id,
            outcome,
            at: new Date(),
          },
        },
        { upsert: true },
      );
    }
  }
  return transferred;
}

async function migrateConfiguredTeachers(connection) {
  if (!process.env.SCALE_TEACHER_MIGRATION) return;
  const Organization = require("../organizations/organization.model");
  const plan = JSON.parse(process.env.SCALE_TEACHER_MIGRATION);
  const workspace = process.env.SCALE_WORKSPACE_ID;
  const count = await migrate({
    api: require("@clerk/express").clerkClient.organizations,
    plan,
    workspace,
    database: connection.name,
    ledger: connection.db.collection("teachermigrations"),
    saveSchool: async (school) => {
      await Organization.findOneAndUpdate(
        {
          clerkOrganizationId: school.id,
          "privateMetadata.scaleWorkspace": workspace,
        },
        {
          $setOnInsert: {
            name: school.name,
            slug:
              school.privateMetadata.scaleSchoolSlug ||
              school.slug ||
              school.id,
            publicMetadata: { public: false },
            privateMetadata: school.privateMetadata,
            fundingMode: "shared",
          },
        },
        { upsert: true, runValidators: true },
      );
    },
  });
  if (count) console.log("Verified migrated teacher affiliations:", count);
}
module.exports = { snapshot, migrate, migrateConfiguredTeachers };
