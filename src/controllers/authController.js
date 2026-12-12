const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { languageCode, languageNames } = require("../utils/language");
const { loadOrganization } = require("../middleware/organizationAccess");

function createToken(userId, sessionVersion = 0) {
  return jwt.sign(
    { id: userId, sessionVersion },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || "7d" }
  );
}

// Public registration is only for patients.
module.exports.register = async (req, res, next) => {
  try {
    const { name, email, password, phone, language, city } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "Name, email and password are required.",
      });
    }

    if (String(password).length < 8) {
      return res.status(400).json({
        success: false,
        message: "Password must be at least 8 characters.",
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existingUser = await User.findOne({ email: normalizedEmail });

    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: "Email already registered.",
      });
    }

    const user = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      password: await bcrypt.hash(password, 12),
      phone: phone || "",
      role: "patient",
      language: language || "Hindi",
      languages: language ? [language] : ["Hindi"],
      city: city || "",
    });

    const userData = user.toObject();
    delete userData.password;
    delete userData.sessionVersion;

    return res.status(201).json({
      success: true,
      token: createToken(user._id, user.sessionVersion),
      user: userData,
    });
  } catch (error) {
    return next(error);
  }
};

// Login for patient, doctor, staff and admin accounts.
module.exports.login = async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const normalizedEmail = String(email || "").trim().toLowerCase();

    const user = await User.findOne({ email: normalizedEmail }).select("+password +sessionVersion");

    if (!user || !(await bcrypt.compare(password || "", user.password))) {
      return res.status(401).json({
        success: false,
        message: "Email or password is incorrect.",
      });
    }

    if (user.status !== "active") {
      return res.status(403).json({
        success: false,
        message: "Account inactive.",
      });
    }

    const userData = user.toObject();
    delete userData.password;
    delete userData.sessionVersion;

    return res.json({
      success: true,
      token: createToken(user._id, user.sessionVersion),
      user: { ...userData, organization: await loadOrganization(user) },
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.me = (req, res) => {
  return res.json({ success: true, user: { ...req.user.toObject(), organization: req.organization } });
};

module.exports.updateProfile = async (req, res, next) => {
  try {
    const allowedFields = [
      "name",
      "phone",
      "language",
      "avatar",
      "specialty",
      "qualification",
      "experienceYears",
      "consultationFee",
      "bio",
      "clinicName",
      "city",
      "languages",
    ];

    const updateData = {};

    allowedFields.forEach((field) => {
      if (req.body[field] !== undefined) {
        updateData[field] = field === "language"
          ? languageNames[languageCode(req.body.language)] : req.body[field];
      }
    });

    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $set: updateData },
      { new: true, runValidators: true }
    ).select("-password");

    return res.json({ success: true, user: { ...user.toObject(), organization: req.organization } });
  } catch (error) {
    return next(error);
  }
};
