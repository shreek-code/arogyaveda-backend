const mongoose = require("mongoose");

const prescriptionAuditSchema = new mongoose.Schema({
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: "Organization", required: true },
  recordId: { type: mongoose.Schema.Types.ObjectId, required: true },
  action: { type: String, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });
prescriptionAuditSchema.index({ recordId: 1, createdAt: -1 });

module.exports = mongoose.model("PrescriptionAudit", prescriptionAuditSchema);
