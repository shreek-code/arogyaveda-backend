const bcrypt = require("bcryptjs");
const User = require("../models/User");

function makeSearchRegex(value) {
  const escapedValue = String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escapedValue, "i");
}

// Public doctor listing with simple filters.
module.exports.list = async (req, res, next) => {
  try {
    const { q, specialty, language, city } = req.query;
    const filter = { role: "doctor", status: "active" };

    if (q) {
      const searchRegex = makeSearchRegex(q);
      filter.$or = [
        { name: searchRegex },
        { specialty: searchRegex },
        { qualification: searchRegex },
      ];
    }

    if (specialty) filter.specialty = makeSearchRegex(specialty);
    if (language) filter.languages = { $in: [makeSearchRegex(language)] };
    if (city) filter.city = makeSearchRegex(city);

    const doctors = await User.find(filter)
      .select("name email phone avatar specialty qualification experienceYears consultationFee bio clinicName city languages language")
      .sort({ createdAt: -1 })
      .limit(100);

    return res.json({ success: true, count: doctors.length, data: doctors });
  } catch (error) {
    return next(error);
  }
};

// Get one doctor profile.
module.exports.get = async (req, res, next) => {
  try {
    const doctor = await User.findOne({
      _id: req.params.id,
      role: "doctor",
      status: "active",
    }).select("name email phone avatar specialty qualification experienceYears consultationFee bio clinicName city languages language");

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
    } = req.body;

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
