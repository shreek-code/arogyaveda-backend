const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const User = require("../models/User");
const Organization = require("../models/Organization");
const Appointment = require("../models/Appointment");
const ClientSubscription = require("../models/ClientSubscription");
const { staffPermissions } = require("../middleware/organizationAccess");

function staffInput(body) {
  const input = {};
  for (const field of ["name", "phone"]) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== "string" || (field === "name" && !body[field].trim())) return null;
    input[field] = body[field].trim();
  }
  if (body.permissions !== undefined) {
    if (!Array.isArray(body.permissions) ||
        body.permissions.some((permission) => typeof permission !== "string" || !Object.hasOwn(staffPermissions, permission))) return null;
    input.permissions = [...new Set(body.permissions)];
  }
  return input;
}

const staffFields = "name email phone status permissions";
const doctorFields = "name email phone avatar status specialty qualification experienceYears consultationFee city languages bio opdAvailable";

async function getOverview(req, res, next) {
  try {
    const organizationId = req.user.organizationId;
    const staff = req.user.role === "staff";
    const [organization, doctors, staffCount, appointments, patients] = await Promise.all([
      staff ? req.organization : Organization.findById(organizationId),
      !staff && req.organization.enabledModules.includes("doctors") ? User.countDocuments({ organizationId, role: "doctor" }) : null,
      !staff && req.organization.enabledModules.includes("staff") ? User.countDocuments({ organizationId, role: "staff" }) : null,
      !staff && req.organization.enabledModules.includes("appointments") ? Appointment.countDocuments({ organizationId }) : null,
      !staff && req.organization.enabledModules.includes("patients") ? Appointment.distinct("patient", { organizationId }).then((ids) => ids.length) : null,
    ]);
    return res.json({ success: true, data: { organization, doctors, staff: staffCount, appointments, patients } });
  } catch (error) {
    return next(error);
  }
}

async function getSubscription(req, res, next) {
  try {
    const data = await ClientSubscription.find({ organizationId: req.user.organizationId })
      .populate("planId").sort({ createdAt: -1 });
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
}

async function getDoctors(req, res, next) {
  try {
    const data = await User.find({ organizationId: req.user.organizationId, role: "doctor" })
      .select(req.user.role === "staff" ? "name specialty qualification city status" : doctorFields)
      .sort({ name: 1 });
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
}

async function getPatients(req, res, next) {
  try {
    const ids = await Appointment.distinct("patient", { organizationId: req.user.organizationId });
    const data = await User.find({ _id: { $in: ids }, role: "patient" })
      .select("name email phone").sort({ name: 1 });
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
}

async function getStaff(req, res, next) {
  try {
    const data = await User.find({ organizationId: req.user.organizationId, role: "staff" })
      .select(staffFields).sort({ name: 1 });
    return res.json({ success: true, data, permissions: staffPermissions });
  } catch (error) {
    return next(error);
  }
}

async function createStaff(req, res, next) {
  try {
    const details = staffInput(req.body);
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const { password } = req.body;
    if (!details?.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        typeof password !== "string" || password.length < 8 || Buffer.byteLength(password) > 72) {
      return res.status(400).json({ success: false, message: "Enter valid staff details, permissions, and a password of at least 8 characters (up to 72 bytes)." });
    }
    if (await User.exists({ email })) {
      return res.status(409).json({ success: false, message: "This email is already registered." });
    }
    const user = await User.create({
      ...details, email, password: await bcrypt.hash(password, 12),
      role: "staff", organizationId: req.user.organizationId,
    });
    const data = user.toObject();
    delete data.password;
    return res.status(201).json({ success: true, data });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ success: false, message: "This email is already registered." });
    return next(error);
  }
}

async function updateStaff(req, res, next) {
  try {
    const details = staffInput(req.body);
    const { status } = req.body;
    if (!mongoose.isObjectIdOrHexString(req.query.id) || !details ||
        (status !== undefined && !["active", "inactive"].includes(status))) {
      return res.status(400).json({ success: false, message: "Enter a valid staff ID, status, and staff details." });
    }
    if (status !== undefined) details.status = status;
    const data = await User.findOneAndUpdate(
      { _id: req.query.id, organizationId: req.user.organizationId, role: "staff" },
      { $set: details },
      { new: true, runValidators: true },
    ).select(staffFields);
    if (!data) return res.status(404).json({ success: false, message: "Staff member not found." });
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
}

module.exports = { getOverview, getSubscription, getDoctors, getPatients, getStaff, createStaff, updateStaff };
