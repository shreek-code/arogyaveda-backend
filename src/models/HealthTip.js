const mongoose = require("mongoose");

const healthTipTranslationSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      trim: true,
    },

    category: {
      type: String,
      trim: true,
    },

    excerpt: {
      type: String,
      trim: true,
    },

    content: {
      type: String,
      trim: true,
    },
  },
  { _id: false },
);

const healthTipSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
    },

    category: {
      type: String,
      default: "Daily Wellness",
    },

    excerpt: {
      type: String,
      required: true,
    },

    content: {
      type: String,
    },

    translations: {
      en: healthTipTranslationSchema,
      hi: healthTipTranslationSchema,
      mr: healthTipTranslationSchema,
      gu: healthTipTranslationSchema,
    },

    readMinutes: {
      type: Number,
      default: 3,
    },

    published: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model(
  "HealthTip",
  healthTipSchema,
);
