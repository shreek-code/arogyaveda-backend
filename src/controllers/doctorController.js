const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const User = require("../models/User");
const Organization = require("../models/Organization");
const { languageNames } = require("../utils/language");
const { opdModules } = require("../middleware/organizationAccess");

const publicFields = {
  name: 1, email: 1, phone: 1, avatar: 1, specialty: 1, qualification: 1,
  experienceYears: 1, consultationFee: 1, bio: 1, clinicName: 1, city: 1,
  languages: 1, language: 1, opdAvailable: 1,
};

function makeSearchRegex(value, exact = false) {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(exact ? "^\\s*" + escaped + "\\s*$" : escaped, "i");
}

function spokenLanguageAliases(value) {
  const key = value.toLowerCase();
  const entry = Object.entries(languageNames).find(([code, name]) =>
    code === key || name.toLowerCase() === key);
  return entry ? [entry[1], entry[0]] : [value];
}

function directoryPipeline(match, opdOnly = false) {
  return [
    { $match: { role: "doctor", status: "active", ...match } },
    { $lookup: {
      from: Organization.collection.name,
      localField: "organizationId",
      foreignField: "_id",
      pipeline: [{ $match: { status: "active" } }, { $project: { enabledModules: 1 } }],
      as: "activeOrganization",
    } },
    { $match: { $or: [{ organizationId: null }, { "activeOrganization.0": { $exists: true } }] } },
    { $set: { opdAvailable: { $and: [
      { $ne: [{ $ifNull: ["$opdAvailable", true] }, false] },
      { $or: [
        { $eq: [{ $ifNull: ["$organizationId", null] }, null] },
        { $setIsSubset: [opdModules, { $ifNull: [{ $arrayElemAt: ["$activeOrganization.enabledModules", 0] }, []] }] },
      ] },
    ] } } },
    ...(opdOnly ? [{ $match: { opdAvailable: true } }] : []),
    { $project: { ...publicFields, createdAt: 1 } },
  ];
}

function directoryOptions(field, unwind = false) {
  return [
    ...(unwind ? [{ $unwind: "$" + field }] : []),
    { $match: { [field]: { $type: "string" } } },
    { $project: { value: { $trim: { input: "$" + field } } } },
    { $match: { value: { $ne: "" } } },
    { $group: { _id: { $toLower: "$value" }, value: { $min: "$value" } } },
  ];
}

function optionLabels(rows, canonicalize = (value) => value) {
  const labels = new Map();
  for (const row of rows) {
    const label = canonicalize(row.value);
    labels.set(label.toLowerCase(), label);
  }
  return [...labels.values()].sort((a, b) => a.localeCompare(b));
}

module.exports.list = async (req, res, next) => {
  try {
    const { q = "", specialty = "", language = "", city = "", page = "1", limit = "100",
      includeFilters = "false", exactFilters = "false", service = "" } = req.query;

    if ([q, specialty, language, city].some((value) => typeof value !== "string" || value.length > 120) ||
        !["", "opd"].includes(service) ||
        ![includeFilters, exactFilters].every((value) => value === "true" || value === "false") ||
        typeof page !== "string" || !/^\d{1,4}$/.test(page) || Number(page) < 1 ||
        typeof limit !== "string" || !/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) {
      return res.status(400).json({ success: false, message: "Invalid doctor directory filters." });
    }

    const filter = {};
    const exact = exactFilters === "true";
    if (q.trim()) {
      const search = makeSearchRegex(q.trim());
      filter.$or = ["name", "specialty", "qualification", "clinicName", "languages"]
        .map((field) => ({ [field]: search }));
      if (spokenLanguageAliases(q.trim()).length > 1) {
        filter.$or.push({ languages: { $in: spokenLanguageAliases(q.trim()).map((value) => makeSearchRegex(value, true)) } });
      }
    }
    if (specialty.trim()) filter.specialty = makeSearchRegex(specialty.trim(), exact);
    if (language.trim()) {
      filter.languages = { $in: spokenLanguageAliases(language.trim())
        .map((value, index) => makeSearchRegex(value, exact || index > 0)) };
    }
    if (city.trim()) filter.city = makeSearchRegex(city.trim(), exact);

    const pageNumber = Number(page);
    const pageSize = Number(limit);
    const facets = {
      results: [{ $match: filter }, { $sort: { createdAt: -1, _id: -1 } },
        { $skip: (pageNumber - 1) * pageSize }, { $limit: pageSize }, { $project: publicFields }],
      total: [{ $match: filter }, { $count: "value" }],
    };
    if (includeFilters === "true") {
      facets.specialties = directoryOptions("specialty");
      facets.languages = directoryOptions("languages", true);
      facets.cities = directoryOptions("city");
    }
    const [result] = await User.aggregate([...directoryPipeline({}, service === "opd"), { $facet: facets }])
      .option({ maxTimeMS: 5000 });
    const data = result.results;
    const total = result.total[0]?.value || 0;
    const pagination = { page: pageNumber, limit: pageSize, total, pages: Math.ceil(total / pageSize) };
    const filters = includeFilters === "true" ? {
      specialties: optionLabels(result.specialties),
      languages: optionLabels(result.languages, (value) => spokenLanguageAliases(value)[0]),
      cities: optionLabels(result.cities),
    } : undefined;
    return res.json({ success: true, count: data.length, data, pagination, ...(filters && { filters }) });
  } catch (error) {
    return next(error);
  }
};

module.exports.get = async (req, res, next) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) {
      return res.status(404).json({ success: false, message: "Doctor not found." });
    }
    const [doctor] = await User.aggregate([
      ...directoryPipeline({ _id: new mongoose.Types.ObjectId(req.params.id) }),
      { $project: publicFields },
    ]).option({ maxTimeMS: 5000 });
    if (!doctor) {
      return res.status(404).json({ success: false, message: "Doctor not found." });
    }
    return res.json({ success: true, data: doctor });
  } catch (error) {
    return next(error);
  }
};

// Admin creates doctor accounts. Public doctor registration is disabled.
module.exports.create = async (req, res, next) => {
  try {
    const {
      name,
      email,
      password,
      phone,
      specialty,
      qualification,
      experienceYears,
      consultationFee,
      city,
      languages,
      bio,
      opdAvailable,
    } = req.body;

    if (req.user.role === "clinic_admin" && opdAvailable !== undefined && typeof opdAvailable !== "boolean") {
      return res.status(400).json({ success: false, message: "OPD availability must be a boolean." });
    }

    if (!name || !email || !password || !specialty || !qualification) {
      return res.status(400).json({
        success: false,
        message: "Name, email, password, specialty and qualification are required.",
      });
    }

    if (String(password).length < 8) {
      return res.status(400).json({
        success: false,
        message: "Password must be at least 8 characters.",
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existingDoctor = await User.findOne({ email: normalizedEmail });

    if (existingDoctor) {
      return res.status(409).json({
        success: false,
        message: "This email is already registered.",
      });
    }

    const doctorLanguages = Array.isArray(languages)
      ? languages
      : String(languages || "Hindi")
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);

    const doctor = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      password: await bcrypt.hash(password, 12),
      phone: phone || "",
      role: "doctor",
      organizationId: req.user.role === "clinic_admin" ? req.user.organizationId : null,
      specialty,
      qualification,
      experienceYears: Number(experienceYears || 0),
      consultationFee: Number(consultationFee || 500),
      city: city || "",
      languages: doctorLanguages,
      language: doctorLanguages[0] || "Hindi",
      bio: bio || "",
      ...(req.user.role === "clinic_admin" && opdAvailable !== undefined && { opdAvailable }),
      status: "active",
    });

    const doctorData = doctor.toObject();
    delete doctorData.password;

    return res.status(201).json({
      success: true,
      message: "Doctor account created successfully.",
      data: doctorData,
    });
  } catch (error) {
    return next(error);
  }
};

// Doctor updates own profile. Admin/staff can update another doctor profile.
module.exports.update = async (req, res, next) => {
  try {
    const doctorId = req.user.role === "doctor" ? req.user._id : req.params.id;
    const allowedFields = [
      "name",
      "phone",
      "avatar",
      "specialty",
      "qualification",
      "experienceYears",
      "consultationFee",
      "bio",
      "clinicName",
      "city",
      "languages",
      "language",
    ];
    const updateData = {};

    allowedFields.forEach((field) => {
      if (req.body[field] !== undefined) {
        updateData[field] = req.body[field];
      }
    });

    const filter = { _id: doctorId, role: "doctor" };
    if (req.user.role !== "doctor") {
      filter.organizationId = req.user.organizationId || null;
      if (req.user.role === "clinic_admin" && req.body.opdAvailable !== undefined) {
        if (typeof req.body.opdAvailable !== "boolean") {
          return res.status(400).json({ success: false, message: "OPD availability must be a boolean." });
        }
        updateData.opdAvailable = req.body.opdAvailable;
      }
      if (req.body.status !== undefined) {
        if (!["active", "inactive"].includes(req.body.status)) {
          return res.status(400).json({ success: false, message: "Invalid doctor status." });
        }
        updateData.status = req.body.status;
      }
    }
    const doctor = await User.findOneAndUpdate(
      filter,
      { $set: updateData },
      { new: true, runValidators: true }
    ).select("-password");

    if (!doctor) {
      return res.status(404).json({ success: false, message: "Doctor not found." });
    }

    return res.json({ success: true, data: doctor });
  } catch (error) {
    return next(error);
  }
};
