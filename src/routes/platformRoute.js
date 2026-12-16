const express = require("express");
const route = express.Router();

const authMiddleware = require("../middleware/authMiddleware");

const platformController = require("../controllers/platformController");
const platformAnalyticsController = require("../controllers/platformAnalyticsController");

// Require an authenticated account
route.use(
  authMiddleware.protect,
);

// Require Super Admin access
route.use(
  authMiddleware.allowRoles("super_admin"),
);

// Get platform totals
route.get(
  "/getPlatformOverview",
  platformController.getPlatformOverview,
);

// Read platform analytics
route.get(
  "/getPlatformAnalytics",
  platformAnalyticsController.getPlatformAnalytics,
);

// Create an organization and its owner account
route.post(
  "/createOrganization",
  platformController.createOrganization,
);

// List organizations
route.get(
  "/getAllOrganizations",
  platformController.getAllOrganizations,
);

// Update an organization
route.put(
  "/updateOrganization",
  platformController.updateOrganization,
);

// Create a subscription plan
route.post(
  "/createSubscriptionPlan",
  platformController.createPlan,
);

// List subscription plans
route.get(
  "/getAllSubscriptionPlans",
  platformController.getAllPlans,
);

// Assign a subscription to an organization
route.post(
  "/assignClientSubscription",
  platformController.assignSubscription,
);

// View organization administrators and subscriptions.
route.get(
  "/getOrganizationDetails",
  platformController.getOrganizationDetails,
);

// Provision an administrator for an existing organization.
route.post(
  "/provisionOrganizationAdmin",
  platformController.provisionOrganizationAdmin,
);

module.exports = route;
