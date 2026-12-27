const { clerkClient, getAuth } = require("@clerk/express");
const Member = require("../services/members/member.model");
const Organization = require("../services/organizations/organization.model");
const Enrollment = require("../services/enrollment/enrollment.model");
const Classroom = require("../services/classroom/classroom.model");
const {
  hasTeacherAccess,
  isSuspendedTeacher,
  teacherInviteRequired,
} = require("../services/organizations/teacherAccess");
const { runAdmin } = require("../services/platform/access");
const { isObjectIdOrHexString: valid } = require("mongoose");

const requireMemberAuth = (options = {}) => {
  return async (req, res, next) => {
    try {
      const auth = getAuth(req);

      if (!auth || !auth.userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      if (auth.orgId) {
        const organization = await Organization.findOne({
          clerkOrganizationId: auth.orgId,
        });
        if (organization && Organization.inWorkspace(organization)) {
          req.organization = organization;
        }
      }

      // Get the Clerk user with their metadata
      const clerkUser = await clerkClient.users.getUser(auth.userId);

      let member = await Member.findOne({
        clerkUserId: auth.userId,
      });

      // Auto-create member if it doesn't exist (handles webhook delays/failures)
      if (!member) {
        console.log(
          `Member not found for Clerk user ${auth.userId}, creating automatically...`,
        );

        // Convert Clerk user to Member data format
        const primaryEmail = clerkUser.emailAddresses?.find(
          (email) => email.id === clerkUser.primaryEmailAddressId,
        );
        const primaryPhone = clerkUser.phoneNumbers?.find(
          (phone) => phone.id === clerkUser.primaryPhoneNumberId,
        );
        const primaryWeb3Wallet = clerkUser.web3Wallets?.find(
          (wallet) => wallet.id === clerkUser.primaryWeb3WalletId,
        );

        const memberData = {
          clerkUserId: clerkUser.id,
          username: clerkUser.username || "",
          email: primaryEmail?.emailAddress || "",
          firstName: clerkUser.firstName || "",
          lastName: clerkUser.lastName || "",
          phone: primaryPhone?.phoneNumber,
          imageUrl: clerkUser.imageUrl || "",
          hasImage: clerkUser.hasImage || false,
          primaryEmailAddressId: clerkUser.primaryEmailAddressId,
          primaryPhoneNumberId: clerkUser.primaryPhoneNumberId,
          primaryWeb3WalletId: clerkUser.primaryWeb3WalletId,
          emailAddresses:
            clerkUser.emailAddresses?.map((email) => ({
              id: email.id,
              verification: email.verification,
            })) || [],
          phoneNumbers:
            clerkUser.phoneNumbers?.map((phone) => ({
              id: phone.id,
              verification: phone.verification,
            })) || [],
          web3Wallets: clerkUser.web3Wallets || [],
          externalAccounts:
            clerkUser.externalAccounts?.map((account) => ({
              id: account.id,
              provider: account.provider,
              providerUserId: account.providerUserId,
              verification: account.verification,
            })) || [],
          publicMetadata: clerkUser.publicMetadata || {},
          privateMetadata: clerkUser.privateMetadata || {},
          unsafeMetadata: clerkUser.unsafeMetadata || {},
          passwordEnabled: clerkUser.passwordEnabled || false,
          twoFactorEnabled: clerkUser.twoFactorEnabled || false,
          totpEnabled: clerkUser.totpEnabled || false,
          backupCodeEnabled: clerkUser.backupCodeEnabled || false,
          createOrganizationEnabled:
            clerkUser.createOrganizationEnabled || false,
          createOrganizationsLimit: clerkUser.createOrganizationsLimit || 0,
          deleteSelfEnabled: clerkUser.deleteSelfEnabled !== false,
          hasVerifiedEmailAddress: clerkUser.hasVerifiedEmailAddress || false,
          hasVerifiedPhoneNumber: clerkUser.hasVerifiedPhoneNumber || false,
          externalId: clerkUser.externalId,
          banned: clerkUser.banned || false,
          locked: clerkUser.locked || false,
          lockoutExpiresInSeconds: clerkUser.lockoutExpiresInSeconds,
          verificationAttemptsRemaining:
            clerkUser.verificationAttemptsRemaining,
          lastActiveAt: clerkUser.lastActiveAt
            ? new Date(clerkUser.lastActiveAt)
            : null,
          clerkCreatedAt: new Date(clerkUser.createdAt),
          clerkUpdatedAt: new Date(clerkUser.updatedAt),
          createdAt: new Date(clerkUser.createdAt),
          updatedAt: new Date(clerkUser.updatedAt),
          lastSignInAt: clerkUser.lastSignInAt
            ? new Date(clerkUser.lastSignInAt)
            : null,
        };

        // Use findOneAndUpdate with upsert to avoid race conditions
        member = await Member.findOneAndUpdate(
          { clerkUserId: auth.userId },
          { $set: memberData },
          { new: true, upsert: true },
        );

        // Populate masked contact info if available
        try {
          await member.populateMaskedContactInfo();
        } catch (error) {
          console.warn(
            "Could not populate masked contact info for auto-created member:",
            error.message,
          );
        }

        console.log(`✅ Auto-created member for Clerk user ${auth.userId}`);
      }

      req.user = member;
      req.clerkUser = clerkUser;

      next();
    } catch (error) {
      console.error("Authentication error requireMemberAuth:", error);
      return res.status(500).json({ message: "Authentication error" });
    }
  };
};

async function loadClassroom(req, classroomId) {
  if (!valid(classroomId) || !req.organization) return;
  const scope = { organization: req.organization._id };
  const classroom = await Classroom.findOne({ ...scope, _id: classroomId });
  if (!classroom) return;
  const enrollment = req.platform
    ? null
    : await Enrollment.findOne({
        ...scope,
        classroomId,
        userId: req.user._id,
        isRemoved: false,
        role: req.isTeacher ? "admin" : "member",
      });
  if (!req.platform && !enrollment) return;
  req.activeClassroom = classroom;
  req.enrollment = enrollment;
  req.classroomRole = req.platform ? "admin" : enrollment.role;
  return classroom;
}

const requireAuth = ({ organizationOptional = false } = {}) => {
  const identity = requireMemberAuth();
  return (req, res, next) =>
    identity(req, res, async () => {
      try {
        const target = req.get("x-platform-organization");
        if (target) {
          if (!require("../services/platform/access").canAdmin(req))
            return res.status(403).json({ error: "Platform access required." });
          const org = valid(target) && (await Organization.findById(target));
          if (!org || !Organization.inWorkspace(org))
            return res.status(404).json({ error: "School not found." });
          req.organization = org;
          req.isTeacher = true;
          req.platform = true;
          const classroomId = req.get("x-platform-classroom");
          if (classroomId && !(await loadClassroom(req, classroomId)))
            return res.status(404).json({ error: "Classroom not found." });
          return runAdmin(req, res, next);
        }
        if (!req.organization) {
          if (organizationOptional) return next();
          return res.status(403).json({ error: "Choose an active school." });
        }
        const orgId = req.organization.clerkOrganizationId;
        const current = await Member.getExistingClerkOrgMembership(
          orgId,
          req.clerkUser.id,
        );
        if (
          !current ||
          current.organization?.id !== orgId ||
          current.publicUserData?.userId !== req.clerkUser.id
        )
          return res
            .status(403)
            .json({ error: "Organization membership required." });
        if (isSuspendedTeacher(current, orgId)) {
          // A suspended school must not prevent access to a different school.
          if (organizationOptional) {
            req.organization = null;
            return next();
          }
          return res.status(403).json({ error: "Access to this school is suspended." });
        }
        req.clerkMembership = current;
        req.isTeacher = hasTeacherAccess(current, orgId);
        if (current.role !== "org:member") {
          const { message, code } = teacherInviteRequired();
          return res.status(403).json({ error: message, code });
        }
        const cached = req.user.getOrganizationMembership(req.organization);
        if (
          cached?.id !== current.id ||
          cached?.role !== current.role ||
          !!cached?.teacher !== req.isTeacher
        )
          await Member.syncOrgMembership(req.user, req.organization, current);
        await loadClassroom(req, req.user.activeClassroom?.classroomId);
        next();
      } catch (error) {
        next(error);
      }
    });
};

// These are SCALE route capabilities, derived only from verified membership
// or the audited platform context. They are not Clerk role checks.
const checkRole = (required) => (req, res, next) => {
  const roles = Array.isArray(required) ? required : [required];
  if (
    req.organization &&
    (req.platform || req.clerkMembership) &&
    roles.includes(req.isTeacher ? "org:admin" : "org:member")
  )
    return next();
  return res.status(403).json({ error: "Insufficient permissions" });
};

const requireActiveClassroom = () => async (req, res, next) => {
  try {
    const id = req.get("x-classroom");
    if (!valid(id))
      return res.status(400).json({ error: "Select a classroom." });
    const room = await loadClassroom(req, id);
    if (!room)
      return res.status(403).json({ error: "Classroom access required." });
    if (
      req.classroomRole !== "admin" &&
      require("../services/classroom/learnerAccess").deny(room, req, res)
    )
      return;
    next();
  } catch (error) {
    next(error);
  }
};

module.exports = {
  requireAuth,
  requireMemberAuth,
  checkRole,
  clerkClient,
  getAuth,
  requireActiveClassroom,
};
