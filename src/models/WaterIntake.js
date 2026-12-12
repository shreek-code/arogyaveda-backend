const mongoose = require("mongoose");

const waterIntakeSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    amountMl: {
      type: Number,
      min: 1,
      max: 3000,
      required: true,
    },

    loggedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model(
  "WaterIntake",
  waterIntakeSchema,
);
