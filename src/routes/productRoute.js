const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const productController = require("../controllers/productController");

// List active products
route.get(
  "/",
  productController.list,
);

// Create a product
route.post(
  "/",
  authMiddleware.protect,
  authMiddleware.legacyAdminOnly,
  productController.create,
);

// Update a product
route.patch(
  "/:id",
  authMiddleware.protect,
  authMiddleware.legacyAdminOnly,
  productController.update,
);

// Deactivate a product
route.delete(
  "/:id",
  authMiddleware.protect,
  authMiddleware.legacyAdminOnly,
  productController.remove,
);

module.exports = route;
