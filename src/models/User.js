const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },

    password: {
      type: String,
      required: true,
      minlength: 8,
      select: false,
    },

    sessionVersion: {
      type: Number,
      default: 0,
      select: false,
    },

    profileImageData: {
      type: Buffer,
      select: false,
    },

    profileImageType: {
      type: String,
      select: false,
    },

    phone: {
      type: String,
      default: "",
    },

    role: {
      type: String,
      enum: ["patient", "doctor", "staff", "admin", "super_admin", "clinic_admin"],
      default: "patient",
    },

    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      default: null,
      index: true,
    },

    permissions: {
      type: [String],
      default: [],
    },

    language: {
      type: String,
      default: "Hindi",
    },

    languages: {
      type: [String],
    },

    status: {
      type: String,
      enum: ["active", "inactive", "suspended"],
      default: "active",
    },

    avatar: {
      type: String,
      default: "",
    },

    specialty: {
      type: String,
      default: "",
    },

    qualification: {
      type: String,
      default: "",
    },

    experienceYears: {
      type: Number,
      default: 0,
    },

    opdAvailable: {
      type: Boolean,
      default: function () {
        return this.role === "doctor" ? true : undefined;
      },
    },

    consultationFee: {
      type: Number,
      default: 500,
    },

    bio: {
      type: String,
      default: "",
    },

    clinicName: {
      type: String,
      default: "",
    },

    city: {
      type: String,
      default: "Bhopal",
    },
  },
  {
    timestamps: true,
  },
);

userSchema.index({
  organizationId: 1,
  role: 1,
  status: 1,
});

module.exports = mongoose.model(
  "User",
  userSchema,
);
