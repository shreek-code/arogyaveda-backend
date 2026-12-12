const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const franchiseController = require("../controllers/franchiseController");

// Submit a franchise enquiry
route.post(
  "/",
  franchiseController.create,
);

// List franchise enquiries
route.get(
  "/",
  authMiddleware.protect,
  authMiddleware.allowRoles("super_admin"),
  franchiseController.list,
);

// Read an individual enquiry and its linked organization.
route.get(
  "/getFranchiseById",
  authMiddleware.protect,
  authMiddleware.allowRoles("super_admin"),
  franchiseController.getById,
);

// Move a pending enquiry through platform review
route.patch(
  "/:id",
  authMiddleware.protect,
  authMiddleware.allowRoles("super_admin"),
  franchiseController.update,
);

module.exports = route;
