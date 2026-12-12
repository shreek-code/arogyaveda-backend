const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const authController = require("../controllers/authController");

// Register a patient account
route.post(
  "/register",
  authController.register,
);

// Log in
route.post(
  "/login",
  authController.login,
);

// Get the current account
route.get(
  "/me",
  authMiddleware.protect,
  authController.me,
);

// Update the current account profile
route.patch(
  "/profile",
  authMiddleware.protect,
  authController.updateProfile,
);

const profileSecurityController = require("../controllers/profileSecurityController");
const ownProfile = authMiddleware.allowRoles("patient", "doctor");
const imageBody = express.raw({ type: ["image/png", "image/jpeg", "image/webp"], limit: "2mb", inflate: false });

// Read directory doctor images or check the signed-in viewer's private access.
route.get(
  "/getProfileImage",
  (req, res, next) => req.headers.authorization ? authMiddleware.protect(req, res, next) : next(),
  profileSecurityController.getImage,
);

// upload Profile Image.
route.post(
  "/uploadProfileImage",
  authMiddleware.protect,
  ownProfile,
  imageBody,
  profileSecurityController.uploadSelf,
);

// remove Profile Image.
route.delete(
  "/removeProfileImage",
  authMiddleware.protect,
  ownProfile,
  profileSecurityController.removeSelf,
);

// change Password.
route.put(
  "/changePassword",
  authMiddleware.protect,
  ownProfile,
  profileSecurityController.limitPasswordAttempts,
  profileSecurityController.changeSelf,
);

module.exports = route;
