const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const chatController = require("../controllers/chatController");

// Require an authenticated patient or doctor
route.use(
  authMiddleware.protect,
  authMiddleware.allowRoles("patient", "doctor"),
);

// List chat contacts
route.get(
  "/contacts",
  chatController.contacts,
);

// List conversation messages
route.get(
  "/messages",
  chatController.list,
);

// Send a chat message
route.post(
  "/messages",
  chatController.send,
);

module.exports = route;
