const mongoose = require("mongoose");

const prescriptionTemplateSchema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: "Organization", required: true, unique: true },
  settings: { type: mongoose.Schema.Types.Mixed, required: true },
  logo: { type: Buffer, select: false },
  logoType: { type: String, select: false },
  version: { type: Number, default: 1 },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
}, { timestamps: true });

module.exports = mongoose.model("PrescriptionTemplate", prescriptionTemplateSchema);
