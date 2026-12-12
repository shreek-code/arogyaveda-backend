const mongoose = require("mongoose");

const organizationThemeImageSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
    },

    contentType: {
      type: String,
      required: true,
    },

    content: {
      type: Buffer,
      required: true,
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model(
  "OrganizationThemeImage",
  organizationThemeImageSchema,
);
