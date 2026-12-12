const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const videoCallController = require("../controllers/videoCallController");

route.use(
  authMiddleware.protect,
  authMiddleware.allowRoles("doctor", "patient"),
);

// Find eligible confirmed appointments.
route.get(
  "/getVideoCallEligibility",
  videoCallController.eligibility,
);

// Ring the authorized participant.
route.post(
  "/initiateVideoCall",
  videoCallController.initiate,
);

// Accept an incoming call.
route.put(
  "/acceptVideoCall",
  videoCallController.accept,
);

// Reject an incoming call.
route.put(
  "/rejectVideoCall",
  videoCallController.reject,
);

// Cancel an outgoing call.
route.put(
  "/cancelVideoCall",
  videoCallController.cancel,
);

// Issue or renew short-lived RTC credentials.
route.post(
  "/generateVideoCallToken",
  videoCallController.token,
);

// End an accepted call.
route.put(
  "/endVideoCall",
  videoCallController.end,
);

// Restore a current call or read a participant’s call.
route.get(
  "/getVideoCallById",
  videoCallController.get,
);

// Read participant call history.
route.get(
  "/getVideoCallHistory",
  videoCallController.history,
);

module.exports = route;
