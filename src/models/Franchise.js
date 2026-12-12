const mongoose = require("mongoose");

const franchiseSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
    },

    contactName: {
      type: String,
    },

    email: {
      type: String,
      required: true,
      lowercase: true,
    },

    phone: {
      type: String,
    },

    city: {
      type: String,
    },

    state: {
      type: String,
    },

    address: {
      type: String,
    },

    status: {
      type: String,
      enum: ["lead", "review", "approved", "active", "inactive", "rejected"],
      default: "lead",
    },

    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      default: null,
    },

    rejectionReason: {
      type: String,
      default: "",
    },

    notes: {
      type: String,
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model(
  "Franchise",
  franchiseSchema,
);
