const mongoose = require("mongoose");
const Appointment = require("../models/Appointment");
const Organization = require("../models/Organization");
const User = require("../models/User");
const { canUseModule, loadOrganization, opdModules } = require("../middleware/organizationAccess");

async function create(req, res, next) {
  try {
    const { doctorId, type, date, time, reason } = req.body;
    if (!doctorId || !date || !time) {
      return res.status(400).json({ success: false, message: "Doctor, date and time are required." });
    }
    const doctor = await User.findOne({ _id: doctorId, role: "doctor", status: "active" });
    const organization = doctor?.organizationId ? await loadOrganization(doctor, { lean: type === "opd" }) : null;
    if (!doctor || (doctor.organizationId && !canUseModule(organization, "appointments"))) {
      return res.status(404).json({ success: false, message: "Doctor is not available for appointments." });
    }
    if (type === "opd" && (doctor.opdAvailable === false ||
        (doctor.organizationId && !opdModules.every((module) => canUseModule(organization, module))))) {
      return res.status(409).json({ success: false, message: "This doctor is not available for OPD appointments." });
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
    const { type, id, page } = req.query;
    if ((type !== undefined && !["online", "opd"].includes(type)) ||
        (id !== undefined && !mongoose.isObjectIdOrHexString(id)) ||
        (page !== undefined && (type !== "opd" || typeof page !== "string" || !/^[1-9]\d{0,3}$/.test(page)))) {
      return res.status(400).json({ success: false, message: "Invalid appointment filters." });
    }
    if (type !== undefined) filter.type = type;
    if (id !== undefined) filter._id = id;
    const query = Appointment.find(filter);
    const administrative = ["clinic_admin", "staff", "admin"].includes(req.user.role);
    if (administrative) query.select(operationFields);
    query.populate("patient", administrative ? "name" : "name email phone avatar")
      .populate("doctor", "name specialty consultationFee city avatar" + (req.user.role === "patient" ? " clinicName" : ""))
      .sort(page === undefined ? { date: 1 } : { date: -1, _id: -1 });
    if (page !== undefined) {
      const pageNumber = Number(page);
      const limit = 50;
      const [data, total] = await Promise.all([
        query.skip((pageNumber - 1) * limit).limit(limit),
        Appointment.countDocuments(filter),
      ]);
      return res.json({ success: true, count: data.length, data,
        pagination: { page: pageNumber, pages: Math.ceil(total / limit), total } });
    }
    const data = await query.limit(id ? 1 : 200);
    if (id && req.user.role === "patient" && data[0]?.type === "opd" && data[0].organizationId) {
      const visit = data[0];
      const clinic = await Organization.findById(visit.organizationId).select("name city").lean();
      if (clinic) data[0] = { ...visit.toObject(), opdLocation: { name: clinic.name, city: clinic.city } };
    }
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
