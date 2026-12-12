const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");
const { requireOrganization } = require("../middleware/organizationAccess");

function manageDoctors(req, res, next) {
  if (req.user.role === "admin") return authMiddleware.legacyAdminOnly(req, res, next);
  return requireOrganization("doctors")(req, res, next);
}

const doctorController = require("../controllers/doctorController");

// List active doctors
route.get(
  "/",
  doctorController.list,
);

// Get an active doctor profile
route.get(
  "/:id",
  doctorController.get,
);

// Create a doctor account
route.post(
  "/",
  authMiddleware.protect,
  manageDoctors,
  doctorController.create,
);

// Update the current doctor's profile
route.patch(
  "/profile/me",
  authMiddleware.protect,
  authMiddleware.allowRoles("doctor"),
  doctorController.update,
);

// Update a doctor profile by ID
route.patch(
  "/:id",
  authMiddleware.protect,
  manageDoctors,
  doctorController.update,
);

const profileSecurityController = require("../controllers/profileSecurityController");
const clinicDoctorAdmin = authMiddleware.allowRoles("clinic_admin");
const imageBody = express.raw({ type: ["image/png", "image/jpeg", "image/webp"], limit: "2mb", inflate: false });

// upload Doctor Profile Image.
route.post(
  "/uploadDoctorProfileImage",
  authMiddleware.protect,
  clinicDoctorAdmin,
  requireOrganization("doctors"),
  imageBody,
  profileSecurityController.uploadDoctor,
);

// remove Doctor Profile Image.
route.delete(
  "/removeDoctorProfileImage",
  authMiddleware.protect,
  clinicDoctorAdmin,
  requireOrganization("doctors"),
  profileSecurityController.removeDoctor,
);

// reset Doctor Password.
route.put(
  "/resetDoctorPassword",
  authMiddleware.protect,
  clinicDoctorAdmin,
  requireOrganization("doctors"),
  profileSecurityController.limitPasswordAttempts,
  profileSecurityController.resetDoctor,
);

module.exports = route;
