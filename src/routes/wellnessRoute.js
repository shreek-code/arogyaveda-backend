const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const wellnessController = require("../controllers/wellnessController");

// List wellness tips
route.get(
  "/tips",
  wellnessController.tips,
);

// Create a wellness tip
route.post(
  "/tips",
  authMiddleware.protect,
  authMiddleware.legacyAdminOnly,
  wellnessController.createTip,
);

// Get today's water intake
route.get(
  "/water",
  authMiddleware.protect,
  authMiddleware.allowRoles("patient"),
  wellnessController.water,
);

// Log water intake
route.post(
  "/water",
  authMiddleware.protect,
  authMiddleware.allowRoles("patient"),
  wellnessController.addWater,
);

module.exports = route;
