const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");
const { requireOrganization } = require("../middleware/organizationAccess");

const organizationController = require("../controllers/organizationController");
const organizationThemeController = require("../controllers/organizationThemeController");

const themeReaders = authMiddleware.allowRoles("clinic_admin", "doctor", "staff", "patient");
const imageUpload = express.raw({ type: ["image/png", "image/jpeg", "image/webp"], limit: "2mb", inflate: false });

// Load the signed-in account and organization.
route.use(
  authMiddleware.protect,
);

// Read the organization overview.
route.get(
  "/getOverview",
  requireOrganization(null),
  organizationController.getOverview,
);

// Read the organization's subscription history.
route.get(
  "/getSubscription",
  requireOrganization(),
  organizationController.getSubscription,
);

// List doctors in the organization.
route.get(
  "/getDoctors",
  requireOrganization("doctors", "doctors.view"),
  organizationController.getDoctors,
);

// List patients associated through organization appointments.
route.get(
  "/getPatients",
  requireOrganization("patients", "patients.view"),
  organizationController.getPatients,
);

// List staff in the organization.
route.get(
  "/getStaff",
  requireOrganization("staff"),
  organizationController.getStaff,
);

// Create a staff account.
route.post(
  "/createStaff",
  requireOrganization("staff"),
  organizationController.createStaff,
);

// Update staff details, status, and permissions.
route.patch(
  "/updateStaff",
  requireOrganization("staff"),
  organizationController.updateStaff,
);

// Resolve branding for a signed-in organization member or appointment patient.
route.get(
  "/getOrganizationTheme",
  themeReaders,
  organizationThemeController.getTheme,
);

// Read a logo only within the same verified organization context.
route.get(
  "/getOrganizationLogo",
  themeReaders,
  organizationThemeController.getLogo,
);

// Save the current organization administrator's presentation preferences.
route.put(
  "/updateOrganizationTheme",
  requireOrganization(),
  organizationThemeController.updateTheme,
);

// Upload or replace a validated raster logo.
route.post(
  "/uploadOrganizationLogo",
  requireOrganization(),
  imageUpload,
  organizationThemeController.uploadLogo,
);

// Remove the selected logo and restore the default fallback.
route.delete(
  "/removeOrganizationLogo",
  requireOrganization(),
  organizationThemeController.removeLogo,
);

// Reset presentation settings for the current organization.
route.put(
  "/resetOrganizationTheme",
  requireOrganization(),
  organizationThemeController.resetTheme,
);

module.exports = route;
