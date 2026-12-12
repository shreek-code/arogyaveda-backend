const mongoose = require("mongoose");

const videoCallSchema = new mongoose.Schema(
  {
    appointmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Appointment",
      required: true,
    },

    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      default: null,
    },

    callerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    receiverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    participants: {
      type: [mongoose.Schema.Types.ObjectId],
      required: true,
      select: false,
    },

    channelName: {
      type: String,
      required: true,
      select: false,
    },

    callType: {
      type: String,
      enum: ["chat", "appointment"],
      required: true,
    },

    status: {
      type: String,
      enum: ["ringing", "accepted", "rejected", "cancelled", "missed", "ended"],
      default: "ringing",
    },

    active: {
      type: Boolean,
      default: true,
    },

    expiresAt: {
      type: Date,
      required: true,
    },

    eligibleUntil: {
      type: Date,
      required: true,
      select: false,
    },

    acceptedAt: {
      type: Date,
    },

    endedAt: {
      type: Date,
    },

    endedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },

    endReason: {
      type: String,
    },

    duration: {
      type: Number,
    },
  },
  {
    timestamps: true,
  },
);

// Each member can have at most one ringing or accepted call across all sessions.
videoCallSchema.index({ participants: 1 }, { unique: true, partialFilterExpression: { active: true } });
videoCallSchema.index({ participants: 1, createdAt: -1 });
videoCallSchema.index({ active: 1, expiresAt: 1 });

module.exports = mongoose.model("VideoCall", videoCallSchema);
