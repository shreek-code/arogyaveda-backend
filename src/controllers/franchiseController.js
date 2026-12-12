const mongoose = require("mongoose");
const Franchise = require("../models/Franchise");

const reviewable = ["lead", "review"];
const states = ["lead", "review", "approved", "rejected", "active", "inactive"];
const enquiryFields = ["name", "contactName", "email", "phone", "city", "state", "address", "notes"];
const organizationFields = "name slug status organizationType ownerName ownerEmail";

async function list(req, res, next) {
  try {
    const { status, search } = req.query;
    const filter = {};
    if (status === "pending") filter.status = { $in: reviewable };
    else if (status === "onboarded") filter.organizationId = { $ne: null };
    else if (states.includes(status)) filter.status = status;
    else if (status) return res.status(400).json({ success: false, message: "Invalid franchise status." });

    if (typeof search === "string" && search.trim()) {
      const term = search.trim().slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = ["name", "contactName", "email", "phone", "city", "state"]
        .map((field) => ({ [field]: { $regex: term, $options: "i" } }));
    }
    const page = Math.max(1, Math.min(100000, parseInt(req.query.page, 10) || 1));
    const limit = Math.max(1, Math.min(300, parseInt(req.query.limit, 10) || 300));
    const [data, total] = await Promise.all([
      Franchise.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit)
        .populate("organizationId", organizationFields),
      Franchise.countDocuments(filter),
    ]);
    return res.json({ success: true, data, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    return next(error);
  }
}

async function create(req, res, next) {
  try {
    const data = {};
    for (const field of enquiryFields) {
      const value = req.body?.[field];
      if (value === undefined) continue;
      if (typeof value !== "string" || value.length > (field === "notes" ? 4000 : 300)) {
        return res.status(400).json({ success: false, message: "Check the franchise enquiry details." });
      }
      data[field] = value.trim();
    }
    if (!data.name || !data.email) {
      return res.status(400).json({ success: false, message: "Business name and email are required." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
      return res.status(400).json({ success: false, message: "Enter a valid email address." });
    }
    return res.status(201).json({ success: true, data: await Franchise.create(data), message: "Enquiry saved." });
  } catch (error) {
    return next(error);
  }
}

async function getById(req, res, next) {
  try {
    if (!mongoose.isObjectIdOrHexString(req.query.id)) {
      return res.status(400).json({ success: false, message: "Invalid franchise ID." });
    }
    const data = await Franchise.findById(req.query.id).populate("organizationId", organizationFields);
    if (!data) return res.status(404).json({ success: false, message: "Franchise not found." });
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
}

async function update(req, res, next) {
  try {
    const { id } = req.params;
    const { status, rejectionReason } = req.body || {};
    if (!mongoose.isObjectIdOrHexString(id)) return res.status(400).json({ success: false, message: "Invalid franchise ID." });
    if (!["review", "approved", "rejected"].includes(status) ||
        (rejectionReason !== undefined && (status !== "rejected" || typeof rejectionReason !== "string" || rejectionReason.length > 1000))) {
      return res.status(400).json({ success: false, message: "Invalid franchise review details." });
    }
    const allowed = status === "review" ? ["lead"] : reviewable;
    const data = await Franchise.findOneAndUpdate(
      { _id: id, status: { $in: allowed }, organizationId: null },
      { $set: { status, rejectionReason: rejectionReason?.trim() || "" } },
      { new: true, runValidators: true },
    );
    if (data) return res.json({ success: true, data });
    if (!await Franchise.exists({ _id: id })) return res.status(404).json({ success: false, message: "Franchise not found." });
    return res.status(409).json({ success: false, message: "This franchise enquiry cannot change to that status." });
  } catch (error) {
    return next(error);
  }
}

module.exports = { list, create, getById, update };
