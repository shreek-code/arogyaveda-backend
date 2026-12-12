const mongoose = require("mongoose");
const Organization = require("../models/Organization");
const Franchise = require("../models/Franchise");
const SubscriptionPlan = require("../models/SubscriptionPlan");
const ClientSubscription = require("../models/ClientSubscription");
const User = require("../models/User");
const bcrypt = require("bcryptjs");

async function provisionOrganization(input, password, session) {
  const { name, slug, organizationType, ownerName, ownerEmail, phone, address, city, enabledModules } = input;
  const [organization] = await Organization.create([{
    name, slug, organizationType, ownerName, ownerEmail, phone, address, city, enabledModules,
  }], { session });
  const [owner] = await User.create([{
    name: ownerName, email: ownerEmail.trim().toLowerCase(), password, phone: phone || "",
    role: "clinic_admin", organizationId: organization._id, status: "active",
  }], { session });
  return { organization, owner };
}

function subscriptionFields(organizationId, plan, details) {
  const { customPrice, startsAt, endsAt, status, enabledModules, notes } = details;
  return { organizationId, planId: plan._id, customPrice, startsAt, endsAt, status,
    enabledModules: enabledModules || plan.modules, notes };
}

function onboardingError(status, message) {
  return Object.assign(new Error(message), { franchiseStatus: status });
}

async function createFranchiseOrganization(id, input) {
  // Prepare the password before opening the transaction. Retries use the same hash.
  const password = await bcrypt.hash(input.ownerPassword, 12);
  return mongoose.connection.transaction(async (session) => {
    const enquiry = await Franchise.findById(id).session(session);
    if (!enquiry) throw onboardingError(404, "Franchise not found.");
    if (enquiry.organizationId) {
      const organization = await Organization.findById(enquiry.organizationId).session(session);
      if (!organization) throw onboardingError(409, "The linked organization could not be found.");
      const owner = await User.findOne({
        organizationId: organization._id, role: "clinic_admin", email: organization.ownerEmail,
      }).session(session);
      return { organization, owner, franchise: enquiry, alreadyOnboarded: true };
    }
    if (enquiry.status !== "approved") throw onboardingError(409, "Approve the franchise enquiry before onboarding.");

    const email = input.ownerEmail.trim().toLowerCase();
    if (await Organization.exists({
      $or: [{ slug: input.slug.trim().toLowerCase() }, { ownerEmail: email }],
    }).session(session) || await User.exists({ email }).session(session)) {
      throw onboardingError(409, "Organization or account already exists.");
    }
    const plan = input.planId ? await SubscriptionPlan.findById(input.planId).session(session) : null;
    if (input.planId && !plan) throw onboardingError(404, "Subscription plan not found.");

    const provisioned = await provisionOrganization({ ...input, organizationType: "franchise" }, password, session);
    if (plan) {
      await ClientSubscription.create([subscriptionFields(provisioned.organization._id, plan,
        { customPrice: input.customPrice, status: "active" })], { session });
    }
    const franchise = await Franchise.findOneAndUpdate(
      { _id: id, status: "approved", organizationId: null },
      { $set: { organizationId: provisioned.organization._id, status: "active" } },
      { session, new: true, runValidators: true },
    );
    if (!franchise) throw onboardingError(409, "The franchise enquiry changed. Refresh and try again.");
    return { ...provisioned, franchise };
  });
}

const createOrganization = async (req, res) => {
  try {
    const { name, slug, organizationType, ownerName, ownerEmail, ownerPassword } = req.body;
    const { franchiseId } = req.query;
    if (franchiseId !== undefined) {
      const { planId, customPrice, enabledModules } = req.body;
      if (!mongoose.isObjectIdOrHexString(franchiseId) || organizationType !== "franchise" ||
          [name, slug, ownerName, ownerEmail].some((field) => typeof field !== "string" || !field.trim()) ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail.trim()) ||
          (enabledModules !== undefined && (!Array.isArray(enabledModules) || enabledModules.some((module) => typeof module !== "string"))) ||
          (planId !== undefined && !mongoose.isObjectIdOrHexString(planId)) ||
          (customPrice !== undefined && (!planId || !Number.isFinite(customPrice) || customPrice < 0))) {
        throw onboardingError(400, "Check the franchise onboarding details.");
      }
      if (typeof ownerPassword !== "string" || ownerPassword.length < 8 || Buffer.byteLength(ownerPassword) > 72) {
        throw onboardingError(400, "Client owner password must be at least 8 characters.");
      }
      const { organization, owner, franchise, alreadyOnboarded } = await createFranchiseOrganization(franchiseId, req.body);
      return res.status(alreadyOnboarded ? 200 : 201).json({
        success: true,
        message: alreadyOnboarded ? "Franchise is already onboarded." : "Franchise onboarded successfully.",
        data: { organization, franchise, owner: owner ? { id: owner._id, name: owner.name, email: owner.email, role: owner.role } : null },
      });
    }

    if (!name || !slug || !organizationType || !ownerName || !ownerEmail || !ownerPassword) {
      return res.status(400).json({
        success: false,
        message: "name, slug, organizationType, ownerName, ownerEmail and ownerPassword are required.",
      });
    }

    const existing = await Organization.findOne({
      $or: [{ slug: String(slug).trim().toLowerCase() }, { ownerEmail: String(ownerEmail).trim().toLowerCase() }],
    });

    if (existing) {
      return res.status(409).json({
        success: false,
        message: "Organization slug or owner email already exists.",
      });
    }

    if (typeof ownerPassword !== "string" || ownerPassword.length < 8 || Buffer.byteLength(ownerPassword) > 72) {
      return res.status(400).json({
        success: false,
        message: "Client owner password must be at least 8 characters.",
      });
    }

    const existingOwner = await User.findOne({ email: String(ownerEmail).trim().toLowerCase() });
    if (existingOwner) {
      return res.status(409).json({
        success: false,
        message: "A user account with this owner email already exists.",
      });
    }

    const password = await bcrypt.hash(ownerPassword, 12);
    const { organization, owner } = await mongoose.connection.transaction((session) =>
      provisionOrganization(req.body, password, session)
    );

    return res.status(201).json({
      success: true,
      message: "Client organization created successfully.",
      data: {
        organization,
        owner: {
          id: owner._id,
          name: owner.name,
          email: owner.email,
          role: owner.role,
        },
      },
    });
  } catch (error) {
    if (error.franchiseStatus) return res.status(error.franchiseStatus).json({ success: false, message: error.message });
    if (error.code === 11000) return res.status(409).json({ success: false, message: "Organization or account already exists." });
    if (error.name === "ValidationError") return res.status(400).json({ success: false, message: "Check the organization details." });
    return res.status(500).json({ success: false, message: "Unable to create organization." });
  }
};

const getAllOrganizations = async (req, res) => {
  try {
    const { search, status, page = 1, limit = 20 } = req.query;
    const query = {};

    if (typeof status === "string" && status) query.status = status;
    if (typeof search === "string" && search) {
      const pattern = search.slice(0, 120).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      query.$or = [
        { name: { $regex: pattern, $options: "i" } },
        { ownerEmail: { $regex: pattern, $options: "i" } },
        { city: { $regex: pattern, $options: "i" } },
      ];
    }

    const pageNumber = Math.max(1, Math.min(100000, Math.trunc(Number(page)) || 1));
    const pageSize = Math.max(1, Math.min(100, Math.trunc(Number(limit)) || 20));
    const skip = (pageNumber - 1) * pageSize;
    const [organizations, total] = await Promise.all([
      Organization.find(query).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
      Organization.countDocuments(query),
    ]);

    return res.status(200).json({
      success: true,
      data: organizations,
      pagination: { total, page: pageNumber, limit: pageSize, pages: Math.ceil(total / pageSize) },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Unable to fetch organizations.",
      error: error.message,
    });
  }
};

const updateOrganization = async (req, res) => {
  try {
    const { id } = req.query;

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid organization id is required in req.query.id.",
      });
    }

    const allowedFields = ["name", "organizationType", "ownerName", "ownerEmail", "phone", "address", "city", "status", "enabledModules", "settings"];
    const updateData = {};

    allowedFields.forEach((field) => {
      if (req.body[field] !== undefined) updateData[field] = req.body[field];
    });

    const organization = await Organization.findByIdAndUpdate(id, updateData, {
      new: true,
      runValidators: true,
    });

    if (!organization) {
      return res.status(404).json({ success: false, message: "Organization not found." });
    }

    return res.status(200).json({
      success: true,
      message: "Organization updated successfully.",
      data: organization,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Unable to update organization.",
      error: error.message,
    });
  }
};

const createPlan = async (req, res) => {
  try {
    const { name, code, description, billingCycle, basePrice, currency, modules, limits } = req.body;

    if (!name || !code || basePrice === undefined) {
      return res.status(400).json({ success: false, message: "name, code and basePrice are required." });
    }

    const plan = await SubscriptionPlan.create({
      name, code, description, billingCycle, basePrice, currency, modules, limits,
    });

    return res.status(201).json({
      success: true,
      message: "Subscription plan created successfully.",
      data: plan,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Unable to create subscription plan.",
      error: error.message,
    });
  }
};

const getAllPlans = async (req, res) => {
  try {
    const plans = await SubscriptionPlan.find().sort({ basePrice: 1 });
    return res.status(200).json({ success: true, data: plans });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Unable to fetch subscription plans.",
      error: error.message,
    });
  }
};

const assignSubscription = async (req, res) => {
  try {
    const { organizationId, planId } = req.body;

    if (!organizationId || !planId) {
      return res.status(400).json({ success: false, message: "organizationId and planId are required." });
    }

    const [organization, plan] = await Promise.all([
      Organization.findById(organizationId),
      SubscriptionPlan.findById(planId),
    ]);

    if (!organization || !plan) {
      return res.status(404).json({ success: false, message: "Organization or subscription plan not found." });
    }

    const subscription = await ClientSubscription.create(subscriptionFields(organizationId, plan, req.body));

    return res.status(201).json({
      success: true,
      message: "Subscription assigned to client successfully.",
      data: subscription,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Unable to assign subscription.",
      error: error.message,
    });
  }
};

const getPlatformOverview = async (req, res) => {
  try {
    const [totalOrganizations, activeOrganizations, totalUsers, activeSubscriptions, totalPlans] = await Promise.all([
      Organization.countDocuments(),
      Organization.countDocuments({ status: "active" }),
      User.countDocuments(),
      ClientSubscription.countDocuments({ status: "active" }),
      SubscriptionPlan.countDocuments({ isActive: true }),
    ]);

    return res.status(200).json({
      success: true,
      data: { totalOrganizations, activeOrganizations, totalUsers, activeSubscriptions, totalPlans },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Unable to fetch platform overview.",
      error: error.message,
    });
  }
};

async function getOrganizationDetails(req, res, next) {
  try {
    const { id } = req.query;
    if (!mongoose.isObjectIdOrHexString(id)) return res.status(400).json({ success: false, message: "A valid organization ID is required." });
    const [organization, admins, subscriptions] = await Promise.all([
      Organization.findById(id),
      User.find({ organizationId: id, role: "clinic_admin" }).select("name email phone status"),
      ClientSubscription.find({ organizationId: id }).populate("planId").sort({ createdAt: -1 }),
    ]);
    if (!organization) return res.status(404).json({ success: false, message: "Organization not found." });
    return res.json({ success: true, data: { organization, admins, subscriptions } });
  } catch (error) {
    return next(error);
  }
}

async function provisionOrganizationAdmin(req, res, next) {
  try {
    const { id } = req.query;
    const { name, password } = req.body;
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    if (!mongoose.isObjectIdOrHexString(id) || typeof name !== "string" || !name.trim() ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        typeof password !== "string" || password.length < 8 || Buffer.byteLength(password) > 72) {
      return res.status(400).json({ success: false, message: "Enter a valid organization, name, email, and password." });
    }
    if (!await Organization.exists({ _id: id })) {
      return res.status(404).json({ success: false, message: "Organization not found." });
    }
    if (await User.exists({ email })) {
      return res.status(409).json({ success: false, message: "This email is already registered." });
    }
    const user = await User.create({
      name: name.trim(), email, password: await bcrypt.hash(password, 12),
      organizationId: id, role: "clinic_admin",
    });
    return res.status(201).json({ success: true, data: { _id: user._id, name: user.name, email: user.email, role: user.role } });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ success: false, message: "This email is already registered." });
    return next(error);
  }
}

module.exports = {
  getOrganizationDetails,
  provisionOrganizationAdmin,
  createOrganization,
  getAllOrganizations,
  updateOrganization,
  createPlan,
  getAllPlans,
  assignSubscription,
  getPlatformOverview,
};
