const platformAdminMiddleware = (req, res, next) => {
  if (!req.user || req.user.role !== "super_admin") {
    return res.status(403).json({
      success: false,
      message: "Super Admin access is required.",
    });
  }

  return next();
};

module.exports = platformAdminMiddleware;
