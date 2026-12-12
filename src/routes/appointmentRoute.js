const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const appointmentController = require("../controllers/appointmentController");

// Require an authenticated account
route.use(
  authMiddleware.protect,
);

// Create an appointment request
route.post(
  "/",
  authMiddleware.allowRoles("patient"),
  appointmentController.create,
);

// List appointments
route.get(
  "/",
  appointmentController.list,
);

// Update an appointment
route.patch(
  "/:id",
  authMiddleware.allowRoles("doctor", "admin", "clinic_admin", "staff"),
  appointmentController.update,
);

// Cancel an appointment
route.patch(
  "/:id/cancel",
  appointmentController.cancel,
);

module.exports = route;
