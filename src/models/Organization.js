const mongoose = require("mongoose");

const organizationSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },

    organizationType: {
      type: String,
      enum: ["doctor", "clinic", "hospital", "franchise"],
      required: true,
    },

    ownerName: {
      type: String,
      required: true,
      trim: true,
    },

    ownerEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },

    phone: {
      type: String,
      default: "",
    },

    address: {
      type: String,
      default: "",
    },

    city: {
      type: String,
      default: "",
    },

    status: {
      type: String,
      enum: ["active", "inactive", "suspended"],
      default: "active",
    },

    enabledModules: {
      type: [String],
      default: ["patients", "doctors", "appointments", "opd", "chat", "pharmacy", "wellness"],
    },

    themeSettings: {
      type: mongoose.Schema.Types.Mixed,
      default: undefined,
      select: false,
    },

    settings: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model(
  "Organization",
  organizationSchema,
);
