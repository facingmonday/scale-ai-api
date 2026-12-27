// Clerk account roles never grant teaching rights. Clerk copies this private
// invitation metadata to the accepted membership, scoped to a single school.
function isTeacherMembership(membership, organizationId) {
  return Boolean(
    organizationId &&
      membership?.id &&
      membership.role === "org:member" &&
      membership.organization?.id === organizationId &&
      membership.privateMetadata?.scaleTeacherOrganization === organizationId,
  );
}

function isSuspendedTeacher(membership, organizationId) {
  return (
    isTeacherMembership(membership, organizationId) &&
    membership.privateMetadata.scaleTeacherSuspended === true
  );
}

function hasTeacherAccess(membership, organizationId) {
  return (
    isTeacherMembership(membership, organizationId) &&
    membership.privateMetadata.scaleTeacherSuspended !== true
  );
}

function teacherInviteRequired() {
  return Object.assign(
    new Error(
      "Teacher access requires an invitation from SCALE for this organization.",
    ),
    { statusCode: 403, code: "TEACHER_INVITE_REQUIRED" },
  );
}

module.exports = {
  hasTeacherAccess,
  isSuspendedTeacher,
  isTeacherMembership,
  teacherInviteRequired,
};
