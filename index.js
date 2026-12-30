require("dotenv").config();

const express = require("express");
const http = require("http");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const User = require("./src/models/User");
const videoCallController = require("./src/controllers/videoCallController");

const app = express();
const server = http.createServer(app);
const clientUrl = process.env.CLIENT_URL || "http://localhost:5173";

const io = new Server(server,
{
  cors: {
    origin: clientUrl,
    credentials: true,
  },
});

// Middleware
app.use(cors({ origin: clientUrl,
  credentials: true }));
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan("dev", { skip: (req) => /^\/api\/v1\/prescriptions(?:[/?]|$)/.test(req.originalUrl) }));

// Attach Socket.IO to every API request.
app.use((req,
res,
next) => {
  req.io = io;
  next();
});

// Authenticate each socket using the same JWT used by REST APIs.
io.use(async (socket,
next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) {
      return next(new Error("Authentication token is required."));
    }

  const decoded = jwt.verify(token,
  process.env.JWT_SECRET);
  const user = await User.findById(decoded.id).select("_id role status +sessionVersion");

  if (!user || user.status !== "active" || (decoded.sessionVersion ?? 0) !== (user.sessionVersion ?? 0) || !["patient",
  "doctor"].includes(user.role)) {
    return next(new Error("You are not allowed to connect to chat."));
  }

socket.user = user;
socket.data.sessionVersion = user.sessionVersion ?? 0;
return next();
} catch (error) {
return next(new Error("Invalid or expired chat session."));
}
});

io.on("connection",
(socket) => {
  // A user can join only their own private room.
  const userId = String(socket.user._id);
  socket.join(userId);
  // Recheck after joining so a concurrent password rotation cannot miss this socket.
  User.findById(userId).select("status +sessionVersion").then((current) => {
    if (current?.status === "active" && (current.sessionVersion ?? 0) === socket.data.sessionVersion) return;
    socket.emit("auth:sessionRevoked");
    socket.disconnect(true);
  }).catch(() => socket.disconnect(true));
  socket.on("disconnect", () => {
    setTimeout(() => videoCallController.closeDisconnected(io, userId)
      .catch((error) => console.error("Video disconnect cleanup:", error.name)), 30000).unref();
  });
});

// Health check
app.get("/api/v1/health",
(req,
res) => {
  return res.json({
    success: true,
    message: "Arogyaveda API is running",
    database: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
  });
});

// API routes
app.use("/api/v1/auth",
require("./src/routes/authRoute"));
app.use("/api/v1/doctors",
require("./src/routes/doctorRoute"));
app.use("/api/v1/appointments",
require("./src/routes/appointmentRoute"));
app.use("/api/v1/products",
require("./src/routes/productRoute"));
app.use("/api/v1/orders",
require("./src/routes/orderRoute"));
app.use("/api/v1/chat",
require("./src/routes/chatRoute"));
app.use("/api/v1/wellness",
require("./src/routes/wellnessRoute"));
app.use("/api/v1/franchises",
require("./src/routes/franchiseRoute"));
app.use("/api/v1/dashboard",
require("./src/routes/dashboardRoute"));

// SaaS platform owner routes
app.use("/api/v1/platform", require("./src/routes/platformRoute"));
app.use("/api/v1/organization", require("./src/routes/organizationRoute"));
app.use("/api/v1/video", require("./src/routes/videoCallRoute"));
app.use("/api/v1/prescriptions", require("./src/routes/prescriptionRoute"));

// 404 and error handlers
app.use((req,
res) => {
  return res.status(404).json({ success: false,
    message: "API route not found." });
});

app.use((error,
req,
res,
next) => {
  if (/^\/api\/v1\/prescriptions(?:\/|$)/.test(req.path)) {
    const status = error.status >= 400 && error.status < 500 ? error.status : 500;
    return res.status(status).json({ success: false, message: "Unable to complete the prescription request." });
  }
  if (/^\/api\/v1\/(?:auth\/(?:changePassword|uploadProfileImage)|doctors\/(?:resetDoctorPassword|uploadDoctorProfileImage))\/?$/i.test(req.path)) {
    const status = error.status >= 400 && error.status < 500 ? error.status : 500;
    return res.status(status).json({ success: false, message: status === 413 ? "The selected image exceeds 2 MB."
      : status < 500 ? "The request body could not be processed." : "Unable to complete the request." });
  }
  console.error("API Error:",
  error);
  return res.status(error.status || 500).json({
    success: false,
    message: error.message || "Internal server error.",
  });
});

// Connect database first, then start the server.
async function startServer() {
  try {
    if (!process.env.MONGO_URI || !process.env.JWT_SECRET) {
      throw new Error("Set MONGO_URI and JWT_SECRET in backend/.env");
    }

  await mongoose.connect(process.env.MONGO_URI);
  let sweeping = false;
  setInterval(async () => {
    if (sweeping) return;
    sweeping = true;
    try { await videoCallController.expireCalls(io); }
    catch (error) { console.error("Video expiry cleanup:", error.name); }
    finally { sweeping = false; }
  }, 5000).unref();
  console.log("MongoDB connected successfully.");

  const PORT = process.env.PORT || 5000;
  server.listen(PORT,
  () => {
    console.log(`Arogyaveda API running at http://localhost:${PORT}`);
  });
} catch (error) {
console.error("Server startup failed:",
error.message);
process.exit(1);
}
}

startServer();

