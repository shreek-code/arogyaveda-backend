const mongoose = require("mongoose");

const reference = (ref, required = true) => ({
  type: mongoose.Schema.Types.ObjectId, ref, required,
});

const prescriptionSchema = new mongoose.Schema({
  organizationId: reference("Organization"),
  doctorId: reference("User"),
  patientId: reference("User"),
  patientName: String,
  appointmentId: reference("Appointment"),
  consultationId: reference("VideoCall", false),
  previousPrescriptionId: reference("Prescription", false),
  lineageKey: { type: String, required: true },
  consultationType: { type: String, enum: ["online", "opd"], required: true },
  status: { type: String, enum: ["draft", "issued", "revoked"], default: "draft" },
  clinical: { type: mongoose.Schema.Types.Mixed, required: true },
  revision: { type: Number, default: 0 },
  prescriptionNumber: { type: String, unique: true, sparse: true },
  snapshot: mongoose.Schema.Types.Mixed,
  pdf: { type: Buffer, select: false },
  logo: { type: Buffer, select: false },
  logoType: { type: String, select: false },
  issuedAt: Date,
  revokedAt: Date,
  revocationReason: String,
}, { timestamps: true });

prescriptionSchema.index({ doctorId: 1, updatedAt: -1 });
prescriptionSchema.index({ patientId: 1, status: 1, issuedAt: -1 });
prescriptionSchema.index({ organizationId: 1, appointmentId: 1 });
prescriptionSchema.index({ appointmentId: 1 }, { unique: true, partialFilterExpression: { status: "draft" } });
prescriptionSchema.index({ appointmentId: 1, lineageKey: 1 }, { unique: true });
prescriptionSchema.index({ previousPrescriptionId: 1 }, {
  unique: true, partialFilterExpression: { previousPrescriptionId: { $type: "objectId" } },
});

module.exports = mongoose.model("Prescription", prescriptionSchema);
