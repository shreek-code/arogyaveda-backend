const Appointment = require("../models/Appointment");
const User = require("../models/User");
const { canUseModule, loadOrganization } = require("../middleware/organizationAccess");

async function create(req, res, next) {
  try {
    const { doctorId, type, date, time, reason } = req.body;
    if (!doctorId || !date || !time) {
      return res.status(400).json({ success: false, message: "Doctor, date and time are required." });
    }
    const doctor = await User.findOne({ _id: doctorId, role: "doctor", status: "active" });
    if (!doctor || (doctor.organizationId && !canUseModule(await loadOrganization(doctor), "appointments"))) {
      return res.status(404).json({ success: false, message: "Doctor is not available for appointments." });
    }
    const appointment = await Appointment.create({
      patient: req.user._id,
      doctor: doctor._id,
      organizationId: doctor.organizationId || null,
      type: type === "opd" ? "opd" : "online",
      date,
      time,
      reason,
    });
    await appointment.populate([
      { path: "patient", select: "name email avatar" },
      { path: "doctor", select: "name specialty consultationFee city avatar" },
    ]);
    req.io?.to(String(doctor._id)).emit("appointment:new", appointment);
    return res.status(201).json({ success: true, data: appointment, message: "Appointment request created." });
  } catch (error) {
    return next(error);
  }
}

const operationFields = "patient doctor type date time status";

async function appointmentScope(req, write = false) {
  const { user, organization } = req;
  if (user.role === "patient") return { patient: user._id };
  if (user.role === "doctor") return { doctor: user._id };
  if (user.role === "admin" && !user.organizationId) {
    const doctors = await User.distinct("_id", { role: "doctor", organizationId: null });
    return { organizationId: null, doctor: { $in: doctors } };
  }
  if (!["clinic_admin", "staff"].includes(user.role) || !canUseModule(organization, "appointments")) return null;
  if (user.role === "staff" && !user.permissions?.includes("appointments.manage") &&
      (write || !user.permissions?.includes("appointments.view"))) return null;
  return { organizationId: user.organizationId };
}

async function list(req, res, next) {
  try {
    const filter = await appointmentScope(req);
    if (!filter) return res.status(403).json({ success: false, message: "Appointment access is not available." });
    if (typeof req.query.status === "string" && req.query.status) filter.status = req.query.status;
    const query = Appointment.find(filter);
    const administrative = ["clinic_admin", "staff", "admin"].includes(req.user.role);
    if (administrative) query.select(operationFields);
    const data = await query.populate("patient", administrative ? "name" : "name email phone avatar")
      .populate("doctor", "name specialty consultationFee city avatar").sort({ date: 1 }).limit(200);
    return res.json({ success: true, count: data.length, data });
  } catch (error) {
    return next(error);
  }
}

async function update(req, res, next) {
  try {
    const filter = await appointmentScope(req, true);
    if (!filter || req.user.role === "patient") {
      return res.status(403).json({ success: false, message: "Not allowed." });
    }
    const changes = {};
    const fields = req.user.role === "doctor" ? ["status", "meetingLink", "notes"] : ["status"];
    for (const field of fields) {
      if (req.body[field] !== undefined) changes[field] = req.body[field];
    }
    const appointment = await Appointment.findOneAndUpdate(
      { ...filter, _id: req.params.id },
      { $set: changes },
      { new: true, runValidators: true },
    ).select(req.user.role === "doctor" ? undefined : operationFields);
    if (!appointment) return res.status(404).json({ success: false, message: "Appointment not found." });
    return res.json({ success: true, data: appointment });
  } catch (error) {
    return next(error);
  }
}

async function cancel(req, res, next) {
  try {
    const filter = await appointmentScope(req, true);
    if (!filter) return res.status(403).json({ success: false, message: "Not allowed." });
    const target = { ...filter, _id: req.params.id };
    const appointment = await Appointment.findOneAndUpdate(
      { ...target, status: { $nin: ["completed", "cancelled"] } },
      { $set: { status: "cancelled" } },
      { new: true },
    ).select(["patient", "doctor"].includes(req.user.role) ? undefined : operationFields);
    if (appointment) return res.json({ success: true, data: appointment });
    if (!await Appointment.exists(target)) {
      return res.status(404).json({ success: false, message: "Appointment not found." });
    }
    return res.status(400).json({ success: false, message: "Cannot cancel this appointment." });
  } catch (error) {
    return next(error);
  }
}

module.exports = { create, list, update, cancel };
