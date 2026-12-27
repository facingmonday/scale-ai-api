const { parseArgs } = require("node:util");

async function manageTeacher(organizations, { org, email, apply }) {
  if (!/^org_[a-zA-Z0-9]+$/.test(org || "") || !email)
    throw new Error("Specify --org org_ID and --email address.");
  const privateMetadata = { scaleTeacherOrganization: org };
  const emailAddress = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailAddress))
    throw new Error("Provide a valid teacher email.");
  if (!apply) return "Dry run. Add --apply to send a teacher invitation.";
  // Omit redirectUrl so Clerk's hosted portal handles ticket validation.
  await organizations.createOrganizationInvitation({
    organizationId: org,
    emailAddress,
    role: "org:member",
    privateMetadata,
  });
  return "Teacher invitation sent.";
}

if (require.main === module) {
  const { values } = parseArgs({
    options: {
      org: { type: "string" },
      email: { type: "string" },
      apply: { type: "boolean" },
    },
  });
  const { clerkClient } = require("@clerk/express");
  manageTeacher(clerkClient.organizations, values)
    .then(console.log)
    .catch((error) => {
      console.error(error.errors?.[0]?.message || error.message);
      process.exitCode = 1;
    });
}

module.exports = { manageTeacher };
