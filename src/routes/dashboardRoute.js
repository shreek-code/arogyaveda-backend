const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const dashboardController = require("../controllers/dashboardController");

// Require an authenticated admin or staff member
route.use(
  authMiddleware.protect,
  authMiddleware.legacyAdminOnly,
);

// Get dashboard totals
route.get(
  "/summary",
  dashboardController.summary,
);

// List user accounts
route.get(
  "/users",
  dashboardController.users,
);

// Get doctor appointment and patient counts
route.get(
  "/doctor-stats",
  dashboardController.doctorStats,
);

// Update a user account status
route.patch(
  "/users/:id",
  dashboardController.updateUser,
);

module.exports = route;
