const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { loadOrganization } = require("./organizationAccess");

async function protect(req, res, next) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) {
    return res.status(401).json({ success: false, message: "Please log in to continue." });
  }

  let payload;
  try {
    payload = jwt.verify(header.slice(7), process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ success: false, message: "Session expired. Please log in again." });
  }

  try {
    const user = await User.findById(payload.id).select("+sessionVersion");
    if (!user || user.status !== "active") {
      return res.status(401).json({ success: false, message: "Account inactive or missing." });
    }
    if ((payload.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) {
      return res.status(401).json({ success: false, message: "Session expired. Please log in again." });
    }
    user.sessionVersion = undefined;
    req.user = user;
    req.organization = await loadOrganization(user);
    return next();
  } catch (error) {
    return next(error);
  }
}

const allowRoles = (...roles) => (req, res, next) => (
  roles.includes(req.user?.role)
    ? next()
    : res.status(403).json({ success: false, message: "You do not have permission." })
);

function legacyAdminOnly(req, res, next) {
  if (req.user.role !== "admin" || req.user.organizationId) {
    return res.status(403).json({ success: false, message: "Platform operations access is required." });
  }
  return next();
}

module.exports = { protect, allowRoles, legacyAdminOnly };
