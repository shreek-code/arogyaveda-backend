const { randomUUID } = require("node:crypto");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const User = require("../models/User");
const Appointment = require("../models/Appointment");
const { imageFormats, validThemeImage } = require("../utils/themeImage");

function problem(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function target(req, managed) {
  if (!managed) return { _id: req.user._id, role: req.user.role, status: "active" };
  if (!mongoose.isObjectIdOrHexString(req.query.id)) return null;
  return { _id: req.query.id, role: "doctor", organizationId: req.user.organizationId };
}

function editImage(managed, remove = false) {
  return async (req, res) => {
    const filter = target(req, managed);
    if (!filter) return problem(res, 400, "Invalid doctor ID.");
    const type = req.headers["content-type"]?.split(";")[0].toLowerCase();
    if (!remove && !validThemeImage(req.body, type, req.query.fileName)) {
      return problem(res, 400, "Choose a valid PNG, JPEG, or WebP image up to 2 MB and 2048 × 2048 pixels.");
    }
    const avatar = remove ? "" : "/auth/getProfileImage?id=" + filter._id + "&v=" + randomUUID();
    const update = remove
      ? { $set: { avatar }, $unset: { profileImageData: 1, profileImageType: 1 } }
      : { $set: { avatar, profileImageData: req.body, profileImageType: type } };
    try {
      const user = await User.findOneAndUpdate(filter, update, { new: true }).select("avatar");
      if (!user) return problem(res, 404, "Account not found.");
      return res.json({ success: true, data: { avatar: user.avatar } });
    } catch {
      return problem(res, 500, "Unable to save the profile image.");
    }
  };
}

async function getImage(req, res) {
  const { id, v } = req.query;
  if (!mongoose.isObjectIdOrHexString(id) || typeof v !== "string" || !/^[a-f0-9-]{36}$/.test(v)) {
    return problem(res, 404, "Profile image not found.");
  }
  try {
    const avatar = "/auth/getProfileImage?id=" + id + "&v=" + v;
    const owner = await User.findOne({ _id: id, avatar }).select("role status organizationId");
    if (!owner) return problem(res, 404, "Profile image not found.");
    const viewer = req.user;
    const isPublic = owner.role === "doctor" && owner.status === "active";
    const self = String(viewer?._id) === id;
    const managesDoctor = viewer?.role === "clinic_admin" && owner.role === "doctor" &&
      req.organization?.status === "active" && req.organization.enabledModules?.includes("doctors") &&
      String(owner.organizationId) === String(viewer.organizationId);
    const careRelationship = owner.role === "patient" && viewer?.role === "doctor" &&
      await Appointment.exists({ patient: owner._id, doctor: viewer._id });
    if (!isPublic && !self && !managesDoctor && !careRelationship) {
      return problem(res, 404, "Profile image not found.");
    }
    const image = await User.findOne({ _id: id, avatar, role: owner.role, status: owner.status,
      organizationId: owner.organizationId || null }).select("+profileImageData +profileImageType");
    if (!image?.profileImageData || !Object.hasOwn(imageFormats, image.profileImageType)) {
      return problem(res, 404, "Profile image not found.");
    }
    return res.set({ "Content-Type": image.profileImageType, "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff" }).send(image.profileImageData);
  } catch {
    return problem(res, 500, "Unable to load the profile image.");
  }
}

const attempts = new Map();
const interval = 15 * 60 * 1000;
function limitPasswordAttempts(req, res, next) {
  const now = Date.now();
  const key = String(req.user._id);
  let attempt = attempts.get(key);
  if (!attempt || attempt.until <= now) {
    if (attempts.size >= 10000) {
      for (const [actor, entry] of attempts) if (entry.until <= now) attempts.delete(actor);
      if (attempts.size >= 10000) return problem(res, 429, "Password changes are temporarily busy.");
    }
    attempt = { count: 0, until: now + interval };
    attempts.set(key, attempt);
  }
  if (attempt.count >= 5) {
    res.set("Retry-After", String(Math.ceil((attempt.until - now) / 1000)));
    return problem(res, 429, "Too many password attempts. Try again later.");
  }
  attempt.count++;
  return next();
}

function changePassword(managed) {
  return async (req, res) => {
    const filter = target(req, managed);
    if (!filter) return problem(res, 400, "Invalid doctor ID.");
    const { currentPassword, newPassword, confirmPassword } = req.body || {};
    if (typeof newPassword !== "string" || newPassword.length < 8 || Buffer.byteLength(newPassword) > 72) {
      return problem(res, 400, "Use at least 8 characters and no more than 72 UTF-8 bytes.");
    }
    if (newPassword !== confirmPassword) return problem(res, 400, "The new passwords do not match.");
    if (!managed && (typeof currentPassword !== "string" || !currentPassword || Buffer.byteLength(currentPassword) > 1024)) {
      return problem(res, 400, "Enter your current password.");
    }
    try {
      const account = await User.findOne(filter).select("+password");
      if (!account) return problem(res, 404, "Account not found.");
      if (!managed && !await bcrypt.compare(currentPassword, account.password)) {
        return problem(res, 400, "The current password is incorrect.");
      }
      if (await bcrypt.compare(newPassword, account.password)) {
        return problem(res, 400, "Choose a password different from the existing password.");
      }
      const updated = await User.findOneAndUpdate({ ...filter, password: account.password }, {
        $set: { password: await bcrypt.hash(newPassword, 12) },
        $inc: { sessionVersion: 1 },
      }, { new: true }).select("_id +sessionVersion");
      if (!updated) return problem(res, 409, "The account changed. Please try again.");
      if (managed) console.info(JSON.stringify({ action: "doctor.password.reset", actorId: req.user._id,
        targetId: updated._id, organizationId: req.user.organizationId, timestamp: new Date() }));
      if (req.io) {
        try {
          const sockets = await req.io.in(String(updated._id)).fetchSockets();
          for (const socket of sockets) {
            if ((socket.data.sessionVersion ?? 0) >= updated.sessionVersion) continue;
            socket.emit("auth:sessionRevoked");
            socket.disconnect(true);
          }
        } catch {
          console.warn("Password updated but socket revocation could not be delivered.");
        }
      }
      return res.json({ success: true, message: managed ? "Doctor password reset." : "Password changed. Sign in with your new password." });
    } catch {
      return problem(res, 500, "Unable to update the password.");
    }
  };
}

module.exports = {
  getImage, limitPasswordAttempts, uploadSelf: editImage(false), removeSelf: editImage(false, true),
  uploadDoctor: editImage(true), removeDoctor: editImage(true, true), changeSelf: changePassword(false),
  resetDoctor: changePassword(true),
};
