const mongoose = require("mongoose"),
  baseSchema = require("../../lib/baseSchema");

const NotificationSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ["email", "sms", "push", "web"],
      required: true,
    },
    recipient: {
      id: { type: mongoose.Schema.Types.ObjectId, required: false },
      type: {
        type: String,
        enum: ["User", "Member", "Admin", "Guest"],
        required: true,
      },
      ref: { type: String, required: true }, // Profiles the model name dynamically
    },
    sender: { type: String, required: false },
    decisionReceipt: {
      type: new mongoose.Schema({
        decisionId: { type: mongoose.Schema.Types.ObjectId, required: true },
        challengeId: { type: mongoose.Schema.Types.ObjectId, required: true },
        classroomId: { type: mongoose.Schema.Types.ObjectId, required: true },
        savedAt: { type: Date, required: true },
        activityEventId: { type: mongoose.Schema.Types.ObjectId, default: null },
        kind: { type: String, enum: ["submit", "update"], required: true },
      }, { _id: false }),
      default: undefined,
    },
    challengeEmailRunId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ChallengeEmail",
      index: true,
    },
    automationTaskRunId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AutomationTaskRun",
      required: false,
    },
    title: { type: String, required: true },
    message: { type: String, required: true },
    templateSlug: { type: String, required: false },
    html: { type: String, required: false },
    text: { type: String, required: false },
    templateData: { type: Object, required: false },
    modelData: { type: Object, required: false }, // New field to profile IDs for template population
    status: {
      type: String,
      enum: [
        "Pending",
        "Sent",
        "Skipped",
        "Failed",
        "Read",
        "Deleted",
        "Unread",
      ],
      default: "Pending",
    },
    metadata: {
      emailSent: { type: Boolean, default: false },
      emailQueued: { type: Boolean, default: false },
      emailSkipped: { type: Boolean, default: false },
      emailSkipReason: { type: String },
      emailError: { type: String },
      smsSent: { type: Boolean, default: false },
      smsQueued: { type: Boolean, default: false },
      smsError: { type: String },
      pushSent: { type: Boolean, default: false },
      pushQueued: { type: Boolean, default: false },
      pushError: { type: String },
    },
  },
  {
    strict: false,
  }
);

// Add the base schema fields
NotificationSchema.add(baseSchema);

NotificationSchema.virtual("id").get(function () {
  return this._id.toHexString();
});

NotificationSchema.set("toJSON", {
  virtuals: true,
});

NotificationSchema.index(
  { automationTaskRunId: 1 },
  { unique: true, sparse: true },
);

NotificationSchema.index({ templateSlug: 1, status: 1, _id: 1 });

// Static method: getReceiver
NotificationSchema.statics.getReceiver = async function (
  recipient,
  templateData,
  modelData,
  organizationId,
  options = {}
) {
  const { resolveEmail = true, throwOnError = false } = options || {};
  if (recipient.type === "Guest") {
    // For guests (users who don't exist yet), use email from templateData
    if (!templateData || (!templateData.email && !templateData.phoneNumber)) {
      console.log(
        "Cannot send notification to Guest: email or phoneNumber not provided in templateData"
      );
      return null;
    }
    return {
      email: templateData.email,
      phoneNumber: templateData.phoneNumber,
      preferences: { email: true, sms: true, push: true }, // Assume guests want all notifications
    };
  } else if (recipient.type === "Member") {
    // Handle Members using local database
    try {
      const Member = require("../members/member.model");

      // Use recipient.id if available, otherwise use modelData.member
      const memberId =
        recipient.id ||
        recipient._id ||
        modelData?.member?._id ||
        modelData?.member?.id ||
        modelData?.member;

      if (!memberId) {
        return null;
      }

      // Use findById since modelData.member contains MongoDB ObjectIds, not Clerk user IDs
      const member = await Member.findById(memberId);

      if (!member) {
        return null;
      }

      // Simulation identities intentionally do not exist in Clerk and must
      // never resolve into an outbound notification recipient.
      if (
        member.isSimulationUser ||
        String(member.clerkUserId || "").startsWith("sim_")
      ) {
        return null;
      }

      // Fetch the organization document if organizationId is provided
      if (organizationId) {
        const Organization = require("../organizations/organization.model");
        const organization = await Organization.findById(organizationId);

        if (!organization) {
          return null;
        }

        // Check if member is in the organization
        const orgMembership = member.getOrganizationMembership(organization);
        if (!orgMembership) {
          return null;
        }
      }

      // IMPORTANT:
      // Avoid hitting Clerk in the API process when we create notifications in bulk
      // (e.g. challenge publish). Email can be resolved later in the email worker.
      const email = resolveEmail ? await member.getEmailFromClerk({ throwOnError }) : "";

      return {
        email: email,
        name: member.fullName || member.name,
        preferences: member.preferences || {
          email: true,
          sms: true,
          push: true,
        },
      };
    } catch (error) {
      if (throwOnError) throw error;
      console.error("Error fetching member from database:", error);
      return null;
    }
  } else if (recipient.ref === "Organization") {
    // TODO: This case checks recipient.ref instead of recipient.type, and "Organization"
    // is not a valid recipient.type in the schema enum ["User", "Member", "Admin", "Guest"].
    // This should be reviewed and either removed or updated to use a valid type.
    // Handle Organization using Clerk
    try {
      const { clerkClient } = require("@clerk/express");

      const orgId = recipient.id || organizationId;
      if (!orgId) {
        console.log("No organization ID provided for Organization recipient");
        return null;
      }

      const organization = await clerkClient.organizations.getOrganization({
        organizationId: orgId,
      });

      if (!organization) {
        return null;
      }

      // For organizations, we might want to get the admin's contact info
      // This is a placeholder - adjust based on your needs
      return {
        email: organization.publicMetadata?.contactEmail || null,
        name: organization.name,
        phoneNumber: organization.publicMetadata?.contactPhone || null,
        preferences: { email: true, sms: true, push: true },
      };
    } catch (error) {
      console.error("Error fetching organization from Clerk:", error);
      return null;
    }
  } else {
    // Handle other recipient types using MongoDB models if they exist
    try {
      // Check if the model exists before trying to use it
      if (!mongoose.models[recipient.ref]) {
        return null;
      }

      const RecipientModel = mongoose.model(recipient.ref);
      const receiver = await RecipientModel.findById(recipient.id);
      if (!receiver) {
        console.log(`${recipient.type} ${recipient.id} not found`);
        return null;
      }
      return receiver;
    } catch (error) {
      console.error(`Error fetching ${recipient.ref} model:`, error);
      return null;
    }
  }
};

// Static method: getOrganization
NotificationSchema.statics.getOrganization = async function (organizationId) {
  try {
    const Organization = require("../organizations/organization.model");

    const organization = await Organization.findById(organizationId);

    return organization;
  } catch (error) {
    console.error(
      `Failed to send notification. Organization ${organizationId} not found:`,
      error.message
    );
    return null;
  }
};

// Static method: checkRecipientPreferences
NotificationSchema.statics.checkRecipientPreferences = function (
  receiver,
  notificationType
) {
  if (receiver?.preferences && !receiver.preferences[notificationType]) {
    return false;
  }
  return true;
};

// Static method: sendEmailNotification
NotificationSchema.statics.sendEmailNotification = async function (
  notification,
  receiver,
  options = {},
) {
  try {
    // Check if email has already been sent or is already queued
    if (
      notification.metadata?.emailSent ||
      notification.metadata?.emailQueued
    ) {
      return true;
    }

    if (
      notification.metadata?.emailSkipped &&
      process.env.SEND_EMAIL !== "true"
    ) {
      return true;
    }

    const { enqueueEmailSending } = require("../../lib/queues/email-worker");

    // Enqueue email sending job
    await enqueueEmailSending({
      notificationId: notification._id.toString(),
      recipient: receiver,
      templateData: notification.templateData,
      templateSlug: notification.templateSlug,
      organizationId:
        notification.organization?._id || notification.organization,
      title: notification.title,
      message: notification.message,
    });

    // Set status to indicate job is queued (don't mark as sent yet)
    await notification.constructor.findByIdAndUpdate(notification._id, {
      "metadata.emailQueued": true,
    });

    return true;
  } catch (error) {
    console.error("Error enqueuing email notification:", error);
    // Profile the error
    await notification.constructor.findByIdAndUpdate(notification._id, {
      "metadata.emailError": error.message,
    });
    if (options.throwOnError) throw error;
    return false;
  }
};

// Static method: sendSmsNotification
NotificationSchema.statics.sendSmsNotification = async function (
  notification,
  receiver,
  organization
) {
  try {
    // Check if SMS has already been sent or is already queued
    if (notification.metadata?.smsSent) {
      return true;
    }

    if (notification.metadata?.smsQueued) {
      console.log(
        `📱 SMS already queued for notification ${notification._id}, skipping`
      );
      return true;
    }

    const { enqueueSmsSending } = require("../../lib/queues/sms-worker");

    // Enqueue SMS sending job
    const job = await enqueueSmsSending({
      notificationId: notification._id.toString(),
      recipient: receiver,
      templateData: notification.templateData,
      templateSlug: notification.templateSlug,
      organizationId: organization._id,
      title: notification.title,
      message: notification.message,
    });

    // Set status to indicate job is queued (don't mark as sent yet)
    await notification.constructor.findByIdAndUpdate(notification._id, {
      "metadata.smsQueued": true,
    });

    return true;
  } catch (error) {
    console.error("Error enqueuing SMS notification:", error);
    // Profile the error
    await notification.constructor.findByIdAndUpdate(notification._id, {
      "metadata.smsError": error.message,
    });
    return false;
  }
};

// Static method: sendPushNotification
NotificationSchema.statics.sendPushNotification = async function (
  notification,
  receiver,
  organization
) {
  try {
    // Check if push notification has already been sent or is already queued
    if (notification.metadata?.pushSent || notification.metadata?.pushQueued) {
      return true;
    }

    const { enqueuePushSending } = require("../../lib/queues/push-worker");

    // Enqueue push notification job
    const job = await enqueuePushSending({
      notificationId: notification._id.toString(),
      recipient: receiver,
      templateData: notification.templateData,
      templateSlug: notification.templateSlug,
      organizationId: organization._id,
      title: notification.title,
      message: notification.message,
    });

    console.log(
      `📲 Push notification job enqueued for notification ${notification._id}: ${job.id}`
    );

    // Set status to indicate job is queued (don't mark as sent yet)
    await notification.constructor.findByIdAndUpdate(notification._id, {
      "metadata.pushQueued": true,
    });

    return true;
  } catch (error) {
    console.error("Error enqueuing push notification:", error);
    // Profile the error
    await notification.constructor.findByIdAndUpdate(notification._id, {
      "metadata.pushError": error.message,
    });
    return false;
  }
};

NotificationSchema.post("save", async function () {
  // Receipts own their enqueue/recovery flow and eligibility checks.
  if (this.decisionReceipt) return;
  try {
    // For email notifications that haven't been sent yet
    if (this.type === "email" && !this.metadata?.emailSent) {
      const receiver = await this.constructor.getReceiver(
        this.recipient,
        this.templateData,
        this.modelData,
        this.organization,
        { resolveEmail: false }
      );

      if (!receiver) {
        return;
      }

      if (!this.constructor.checkRecipientPreferences(receiver, "email")) {
        return;
      }

      await this.constructor.sendEmailNotification(this, receiver);
    } else if (this.type === "sms" && !this.metadata.smsSent) {
      const receiver = await this.constructor.getReceiver(
        this.recipient,
        this.templateData,
        this.modelData,
        this.organization
      );
      if (!receiver) return;

      // Check if receiver has a phone number
      if (!receiver.phoneNumber) {
        console.log(
          `Cannot send SMS to ${this.recipient.type} ${this.recipient.id}: phone number not provided`
        );
        return;
      }

      const organization = await this.constructor.getOrganization(
        this.organization
      );
      if (!organization) return;

      if (!this.constructor.checkRecipientPreferences(receiver, "sms")) {
        console.log(
          `Cannot send SMS to ${this.recipient.type} ${this.recipient.id}: preferences not set`
        );
        return;
      }

      await this.constructor.sendSmsNotification(this, receiver, organization);
    } else if (this.type === "push" && !this.metadata.pushSent) {
      const receiver = await this.constructor.getReceiver(
        this.recipient,
        this.templateData,
        this.modelData,
        this.organization
      );
      if (!receiver) return;

      // Check if receiver has user ID for push notifications
      if (!receiver.id && !receiver.userId) {
        console.log(
          `Cannot send push notification to ${this.recipient.type} ${this.recipient.id}: no user ID provided`
        );
        return;
      }

      const organization = await this.constructor.getOrganization(
        this.organization
      );
      if (!organization) return;

      if (!this.constructor.checkRecipientPreferences(receiver, "push")) {
        console.log(
          `Cannot send push notification to ${this.recipient.type} ${this.recipient.id}: preferences not set`
        );
        return;
      }

      await this.constructor.sendPushNotification(this, receiver, organization);
    }
  } catch (error) {
    console.error(
      `❌ Error in notification post-save hook for notification ${this._id}:`,
      error.message,
      error.stack
    );
  }
});

module.exports = mongoose.model("Notification", NotificationSchema);
