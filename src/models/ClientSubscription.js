const mongoose = require("mongoose");

const clientSubscriptionSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },

    planId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SubscriptionPlan",
      required: true,
    },

    customPrice: {
      type: Number,
      min: 0,
    },

    currency: {
      type: String,
      default: "INR",
    },

    startsAt: {
      type: Date,
      default: Date.now,
    },

    endsAt: {
      type: Date,
    },

    status: {
      type: String,
      enum: ["trial", "active", "past_due", "cancelled", "expired"],
      default: "trial",
    },

    enabledModules: {
      type: [String],
      default: [],
    },

    notes: {
      type: String,
      default: "",
    },
  },
  {
    timestamps: true,
  },
);

clientSubscriptionSchema.index({
  organizationId: 1,
  status: 1,
});

module.exports = mongoose.model(
  "ClientSubscription",
  clientSubscriptionSchema,
);
