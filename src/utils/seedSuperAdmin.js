require("dotenv").config();

const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const User = require("../models/User");

async function seedSuperAdmin() {
  try {
    if (!process.env.MONGO_URI) {
      throw new Error("MONGO_URI is missing from backend/.env");
    }

    await mongoose.connect(process.env.MONGO_URI);

    const email = (process.env.SUPER_ADMIN_EMAIL || "superadmin@arogyaveda.local").toLowerCase();
    const password = process.env.SUPER_ADMIN_PASSWORD || "ChangeMe@12345";
    const existing = await User.findOne({ email });

    if (existing) {
      console.log("Super Admin already exists:", email);
      return;
    }

    const hashedPassword = await bcrypt.hash(password, 12);
    await User.create({
      name: "Arogyaveda Platform Owner",
      email,
      password: hashedPassword,
      role: "super_admin",
      status: "active",
    });

    console.log("Super Admin created:", email);
    console.log("Change the initial password immediately after first login.");
  } catch (error) {
    console.error("Super Admin seed failed:", error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

seedSuperAdmin();
