const mongoose = require("mongoose");
const Organization = require("../models/Organization");
const Appointment = require("../models/Appointment");
const User = require("../models/User");
const VideoCall = require("../models/VideoCall");
const OrganizationThemeImage = require("../models/OrganizationThemeImage");
const { imageFormats, validThemeImage } = require("../utils/themeImage");

const colorKeys = [
  "primaryColor", "secondaryColor", "accentColor", "backgroundColor", "surfaceColor",
  "sidebarBackgroundColor", "sidebarTextColor", "headerBackgroundColor", "headerTextColor",
  "buttonColor", "buttonTextColor", "textColor", "headingColor", "borderColor",
];
const fonts = ["default", "Inter", "Poppins", "Roboto", "Open Sans", "Lato", "Montserrat"];
const logoSlots = ["logo", "darkLogo"];
const baseTheme = { brandName: "", fontFamily: "default", headingFontFamily: "default", fontSize: 16, appearanceMode: "light" };

function presentation(theme = {}) {
  const colors = Object.fromEntries(colorKeys.filter((key) => theme[key]).map((key) => [key, theme[key]]));
  const values = Object.fromEntries(Object.keys(baseTheme).filter((key) => theme[key] !== undefined).map((key) => [key, theme[key]]));
  const images = Object.fromEntries(logoSlots.filter((slot) => theme[slot]).map((slot) => [slot, String(theme[slot])]));
  return {
    ...baseTheme, ...values, ...colors, ...images,
    customized: Object.entries(values).some(([key, value]) => value !== baseTheme[key]) ||
      Object.keys(colors).length > 0 || Object.keys(images).length > 0,
  };
}

function validateTheme(body) {
  if (!body || Array.isArray(body) || typeof body !== "object") return null;
  const changes = {};
  for (const [key, value] of Object.entries(body)) {
    if (colorKeys.includes(key) && (value === null || (typeof value === "string" && /^#[\da-f]{6}$/i.test(value)))) {
      changes[key] = value?.toLowerCase() ?? null;
    } else if (key === "brandName" && typeof value === "string" && value.length <= 80 && !/[<>\x00-\x1f\x7f]/.test(value)) {
      changes[key] = value.trim();
    } else if (["fontFamily", "headingFontFamily"].includes(key) && fonts.includes(value)) {
      changes[key] = value;
    } else if (key === "appearanceMode" && ["light", "dark", "system"].includes(value)) {
      changes[key] = value;
    } else if (key === "fontSize" && Number.isInteger(value) && value >= 13 && value <= 20) {
      changes[key] = value;
    } else {
      return null;
    }
  }
  return Object.keys(changes).length ? changes : null;
}

async function patientThemeOrganization(req) {
  const { doctorId, appointmentId, callId } = req.query;
  const contexts = [doctorId, appointmentId, callId].filter((value) => value !== undefined);
  if (contexts.length !== 1 || !mongoose.isObjectIdOrHexString(contexts[0])) return null;

  const patient = req.user._id;
  let doctor = doctorId;
  let recordedOrganization;
  if (doctorId) {
    // Same active doctor and shared appointment relationship used by text chat.
    if (!await Appointment.exists({ patient, doctor })) return null;
  } else {
    let call;
    if (callId) {
      call = await VideoCall.findOne({
        _id: callId, participants: patient, active: true,
        status: { $in: ["ringing", "accepted"] }, expiresAt: { $gt: new Date() },
      }).select("callerId receiverId appointmentId organizationId");
      if (!call?.organizationId) return null;
      doctor = String(call.callerId) === String(patient) ? call.receiverId : call.callerId;
    }
    const appointment = await Appointment.findOne({
      _id: call ? call.appointmentId : appointmentId,
      patient,
      ...(call ? { doctor, status: "confirmed", type: "online", organizationId: call.organizationId }
        : { status: { $ne: "cancelled" }, organizationId: { $ne: null } }),
    }).select("doctor organizationId");
    if (!appointment?.organizationId) return null;
    doctor = appointment.doctor;
    recordedOrganization = appointment.organizationId;
  }

  const assignedDoctor = await User.findOne({ _id: doctor, role: "doctor", status: "active" }).select("organizationId");
  if (!assignedDoctor?.organizationId) return null;
  if (recordedOrganization && String(recordedOrganization) !== String(assignedDoctor.organizationId)) return null;
  return assignedDoctor.organizationId;
}

async function resolveThemeOrganization(req) {
  const organizationId = req.user.role === "patient"
    ? await patientThemeOrganization(req) : req.organization?._id;
  if (!organizationId) return null;
  return Organization.findOne({ _id: organizationId, status: "active" }).select("+themeSettings name");
}

function managerFilter(req) {
  return { _id: req.user.organizationId, status: "active" };
}

function managementDenied(res) {
  return res.status(403).json({ success: false, message: "Organization branding access is not available." });
}

async function getTheme(req, res, next) {
  try {
    const organization = await resolveThemeOrganization(req);
    if (!organization && (req.user.role === "patient" || req.organization)) return managementDenied(res);
    return res.set("Cache-Control", "private, no-store").json({ success: true, data: {
      organizationName: organization?.name || null,
      theme: presentation(organization?.themeSettings),
    } });
  } catch (error) {
    return next(error);
  }
}

async function updateTheme(req, res, next) {
  try {
    const changes = validateTheme(req.body);
    if (!changes) return res.status(400).json({ success: false, message: "Use supported theme fields, HEX colors, fonts, and a font size of 13–20." });
    const set = { "themeSettings.updatedAt": new Date(), "themeSettings.updatedBy": req.user._id };
    const unset = {};
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) unset["themeSettings." + key] = 1;
      else set["themeSettings." + key] = value;
    }
    const update = { $set: set };
    if (Object.keys(unset).length) update.$unset = unset;
    const organization = await Organization.findOneAndUpdate(managerFilter(req), update, { new: true }).select("+themeSettings name");
    if (!organization) return managementDenied(res);
    return res.json({ success: true, data: presentation(organization.themeSettings) });
  } catch (error) {
    return next(error);
  }
}

async function deleteImages(organizationId, ids) {
  const imageIds = ids.filter(Boolean);
  if (!imageIds.length) return;
  try {
    await OrganizationThemeImage.deleteMany({ organizationId, _id: { $in: imageIds } });
  } catch (error) {
    console.error("Organization logo cleanup failed", String(organizationId), error.name);
  }
}

async function uploadLogo(req, res, next) {
  try {
    const { slot = "logo", fileName } = req.query;
    const contentType = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    if (!logoSlots.includes(slot) || !validThemeImage(req.body, contentType, fileName)) {
      return res.status(400).json({ success: false, message: "Choose a valid PNG, JPEG, or WebP image of up to 2 MB and 2048 × 2048 pixels." });
    }
    const organizationId = req.user.organizationId;
    const image = await OrganizationThemeImage.create({ organizationId, contentType, content: req.body });
    let old;
    try {
      old = await Organization.findOneAndUpdate(managerFilter(req), { $set: {
        ["themeSettings." + slot]: image._id,
        "themeSettings.updatedAt": new Date(),
        "themeSettings.updatedBy": req.user._id,
      } }).select("+themeSettings name");
    } catch (error) {
      // An ambiguous write may have succeeded. Delete only after confirming the image is unlinked.
      const linked = await Organization.exists({ _id: organizationId, ["themeSettings." + slot]: image._id })
        .catch(() => true);
      if (!linked) await deleteImages(organizationId, [image._id]);
      throw error;
    }
    if (!old) {
      await deleteImages(organizationId, [image._id]);
      return managementDenied(res);
    }
    await deleteImages(organizationId, [old.themeSettings?.[slot]]);
    return res.status(201).json({ success: true, data: { slot, imageId: image._id } });
  } catch (error) {
    return next(error);
  }
}

async function getLogo(req, res, next) {
  try {
    const { slot = "logo" } = req.query;
    if (!logoSlots.includes(slot)) return res.status(400).json({ success: false, message: "Invalid logo type." });
    const organization = await resolveThemeOrganization(req);
    if (!organization) return managementDenied(res);
    const imageId = organization.themeSettings?.[slot];
    const image = imageId && await OrganizationThemeImage.findOne({ _id: imageId, organizationId: organization._id });
    if (!image || !Object.hasOwn(imageFormats, image.contentType)) {
      return res.status(404).json({ success: false, message: "Custom logo not found." });
    }
    return res.set({
      "Content-Type": image.contentType, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
    }).send(image.content);
  } catch (error) {
    return next(error);
  }
}

async function removeLogo(req, res, next) {
  try {
    const { slot = "logo" } = req.query;
    if (!logoSlots.includes(slot)) return res.status(400).json({ success: false, message: "Invalid logo type." });
    const old = await Organization.findOneAndUpdate(managerFilter(req), {
      $unset: { ["themeSettings." + slot]: 1 },
      $set: { "themeSettings.updatedAt": new Date(), "themeSettings.updatedBy": req.user._id },
    }).select("+themeSettings name");
    if (!old) return managementDenied(res);
    await deleteImages(req.user.organizationId, [old.themeSettings?.[slot]]);
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
}

async function resetTheme(req, res, next) {
  try {
    const old = await Organization.findOneAndUpdate(managerFilter(req), { $set: {
      themeSettings: { updatedAt: new Date(), updatedBy: req.user._id },
    } }).select("+themeSettings name");
    if (!old) return managementDenied(res);
    await deleteImages(req.user.organizationId, logoSlots.map((slot) => old.themeSettings?.[slot]));
    return res.json({ success: true, data: presentation() });
  } catch (error) {
    return next(error);
  }
}

module.exports = { getTheme, updateTheme, uploadLogo, getLogo, removeLogo, resetTheme };
