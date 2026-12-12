const User = require("../models/User");
const Appointment = require("../models/Appointment");
const Product = require("../models/Product");
const Order = require("../models/Order");
const Franchise = require("../models/Franchise");

// Summary cards for the admin dashboard.
module.exports.summary = async (req, res, next) => {
  try {
    const [patients, doctors, staff, appointments, pendingAppointments, products, orders, franchises] =
      await Promise.all([
        User.countDocuments({ role: "patient", organizationId: null }),
        User.countDocuments({ role: "doctor", organizationId: null }),
        User.countDocuments({ role: "staff", organizationId: null }),
        Appointment.countDocuments({ organizationId: null }),
        Appointment.countDocuments({ status: "pending", organizationId: null }),
        Product.countDocuments({ status: "active" }),
        Order.countDocuments(),
        Franchise.countDocuments(),
      ]);

    return res.json({
      success: true,
      data: {
        patients,
        doctors,
        staff,
        appointments,
        pendingAppointments,
        products,
        orders,
        franchises,
      },
    });
  } catch (error) {
    return next(error);
  }
};

// Search all platform accounts.
module.exports.users = async (req, res, next) => {
  try {
    const manageableRoles = ["patient", "doctor", "staff"];
    const filter = { organizationId: null, role: { $in: manageableRoles } };

    if (req.query.role) {
      if (!manageableRoles.includes(req.query.role)) return res.json({ success: true, count: 0, data: [] });
      filter.role = req.query.role;
    }

    if (req.query.q) {
      const searchRegex = new RegExp(String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [
        { name: searchRegex },
        { email: searchRegex },
      ];
    }

    const users = await User.find(filter)
      .select("-password")
      .sort({ createdAt: -1 })
      .limit(300);

    return res.json({ success: true, count: users.length, data: users });
  } catch (error) {
    return next(error);
  }
};

// Admin updates a user's role or active status.
module.exports.updateUser = async (req, res, next) => {
  try {
    const updateData = {};

    // Admin can activate/deactivate accounts from this endpoint.
    // Role changes are intentionally not accepted here.
    if (req.body.status !== undefined) {
      updateData.status = req.body.status;
    }

    const user = await User.findOneAndUpdate(
      { _id: req.params.id, organizationId: null, role: { $in: ["patient", "doctor", "staff"] } },
      { $set: updateData },
      { new: true, runValidators: true }
    ).select("-password");

    if (!user) {
      return res.status(404).json({ success: false, message: "User not found." });
    }

    return res.json({ success: true, data: user });
  } catch (error) {
    return next(error);
  }
};

// Admin gets doctor-wise unique patient and appointment counts.
module.exports.doctorStats = async (req, res, next) => {
  try {
    const doctors = await User.find({ role: "doctor", organizationId: null })
      .select("name email specialty city status")
      .sort({ name: 1 });

    const doctorIds = doctors.map((doctor) => doctor._id);
    const appointmentStats = await Appointment.aggregate([
      { $match: { doctor: { $in: doctorIds }, organizationId: null } },
      {
        $group: {
          _id: "$doctor",
          patientIds: { $addToSet: "$patient" },
          appointmentCount: { $sum: 1 },
        },
      },
    ]);

    const statsMap = new Map();

    appointmentStats.forEach((item) => {
      statsMap.set(String(item._id), {
        patientCount: item.patientIds.length,
        appointmentCount: item.appointmentCount,
      });
    });

    const data = doctors.map((doctor) => ({
      ...doctor.toObject(),
      ...(statsMap.get(String(doctor._id)) || {
        patientCount: 0,
        appointmentCount: 0,
      }),
    }));

    return res.json({ success: true, count: data.length, data });
  } catch (error) {
    return next(error);
  }
};
