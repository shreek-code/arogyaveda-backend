const Organization = require("../models/Organization");
const opdModules = Object.freeze(["appointments", "opd"]);

const staffPermissions = Object.freeze({
  "doctors.view": "doctors",
  "patients.view": "patients",
  "appointments.view": "appointments",
  "appointments.manage": "appointments",
});

function canUseModule(organization, module) {
  return Boolean(
    organization?.status === "active" &&
    (!module || organization.enabledModules?.includes(module))
  );
}

function requireOrganization(module, ...permissions) {
  return (req, res, next) => {
    const { user, organization } = req;
    const allowedRole = user.role === "clinic_admin" ||
      (user.role === "staff" && (module === null || (permissions.length > 0 &&
        permissions.some((permission) => staffPermissions[permission] === module &&
          user.permissions?.includes(permission)))));
    if (!allowedRole || !canUseModule(organization, module)) {
      return res.status(403).json({ success: false, message: "Organization access is not available." });
    }
    return next();
  };
}

async function loadOrganization(user, { lean = false } = {}) {
  if (!user.organizationId || !["clinic_admin", "staff", "doctor"].includes(user.role)) return null;
  const query = Organization.findById(user.organizationId).select("name status enabledModules");
  return lean ? query.lean() : query;
}

module.exports = { staffPermissions, opdModules, canUseModule, requireOrganization, loadOrganization };
