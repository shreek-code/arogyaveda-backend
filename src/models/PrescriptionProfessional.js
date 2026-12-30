const mongoose = require("mongoose");

const prescriptionProfessionalSchema = new mongoose.Schema({
  doctorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
  registration: { type: String, required: true },
  authority: { type: String, required: true },
  verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  verifiedAt: Date,
  signature: { type: Buffer, select: false },
  signatureType: { type: String, select: false },
}, { timestamps: true });

module.exports = mongoose.model("PrescriptionProfessional", prescriptionProfessionalSchema);
