const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const orderController = require("../controllers/orderController");

// Require an authenticated account
route.use(
  authMiddleware.protect,
);

// Place an order
route.post(
  "/",
  authMiddleware.allowRoles("patient"),
  orderController.create,
);

// List orders
route.get(
  "/",
  authMiddleware.allowRoles("patient", "admin"),
  orderController.list,
);

// Update an order
route.patch(
  "/:id",
  authMiddleware.legacyAdminOnly,
  orderController.update,
);

module.exports = route;
