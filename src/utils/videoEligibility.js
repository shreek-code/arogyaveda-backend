const Appointment = require("../models/Appointment");
const User = require("../models/User");
const { loadOrganization, canUseModule } = require("../middleware/organizationAccess");

function consultationWindow(date, time) {
  const match = /^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i.exec(String(time).trim());
  if (!date || !match || Number(match[2]) > 59) return null;
  let hour = Number(match[1]);
  if (match[3]) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (match[3].toUpperCase() === "PM" ? 12 : 0);
  } else if (hour > 23) return null;
  const day = new Date(date);
  if (Number.isNaN(day.getTime())) return null;
  // Booking stores a date-only value plus a separate wall-clock time.
  const start = Date.parse(day.toISOString().slice(0, 10) + "T" +
    String(hour).padStart(2, "0") + ":" + match[2] + ":00+05:30");
  return { from: start - 15 * 60000, until: start + 90 * 60000 };
}

async function eligibleAppointments(user, criteria, source, { now = Date.now(), doctorInitiated = user.role === "doctor" } = {}) {
  const peerField = user.role === "doctor" ? "patient" : "doctor";
  const filter = {
    [user.role]: user._id, type: "online", status: "confirmed",
  };
  if (!doctorInitiated) filter.date = { $gte: new Date(now - 2 * 86400000), $lte: new Date(now + 86400000) };
  if (criteria.appointmentId) filter._id = criteria.appointmentId;
  if (criteria.recipientId) filter[peerField] = criteria.recipientId;
  const appointments = await Appointment.find(filter).select("doctor patient date time organizationId").sort({ date: -1 }).lean();
  const results = [];
  const users = new Map();
  const organizations = new Map();

  for (const appointment of appointments) {
    const window = consultationWindow(appointment.date, appointment.time);
    if (!window || (!doctorInitiated && (now < window.from || now >= window.until))) continue;
    const peerId = String(appointment[peerField]);
    if (!users.has(peerId)) {
      users.set(peerId, await User.findOne({ _id: peerId, role: peerField, status: "active" }).select("name avatar role organizationId"));
    }
    const peer = users.get(peerId);
    if (!peer) continue;
    const doctor = user.role === "doctor" ? user : peer;
    const organizationId = String(doctor.organizationId || "");
    if (String(appointment.organizationId || "") !== organizationId) continue;
    if (organizationId) {
      if (!organizations.has(organizationId)) organizations.set(organizationId, await loadOrganization(doctor));
      const organization = organizations.get(organizationId);
      if (!canUseModule(organization, "appointments") || (source === "chat" && !canUseModule(organization, "chat"))) continue;
    }
    results.push({ appointment, peer, eligibleUntil: doctorInitiated ? null : new Date(window.until) });
  }
  return results;
}

async function explainChatIneligibility(user, recipientId, now = Date.now()) {
  const peerField = user.role === "doctor" ? "patient" : "doctor";
  const pair = { [user.role]: user._id, [peerField]: recipientId };
  if (!await Appointment.exists(pair)) return "Video calling is unavailable for this conversation.";
  const peer = await User.findOne({ _id: recipientId, role: peerField, status: "active" }).select("organizationId role");
  if (!peer) return "This contact is unavailable for video calls.";
  const doctor = user.role === "doctor" ? user : peer;
  const appointments = await Appointment.find({ ...pair, type: "online", status: "confirmed" })
    .select("date time organizationId").lean();
  if (!appointments.length) return "A confirmed online appointment is required.";
  const organizationId = String(doctor.organizationId || "");
  const scoped = appointments.filter((item) => String(item.organizationId || "") === organizationId);
  if (organizationId) {
    const organization = await loadOrganization(doctor);
    if (!canUseModule(organization, "appointments") || !canUseModule(organization, "chat")) {
      return "Video consultation is unavailable for this organization.";
    }
  }
  if (!scoped.length) return "Video consultation is unavailable for this organization.";
  const windows = scoped.map((item) => consultationWindow(item.date, item.time)).filter(Boolean);
  if (windows.length && (user.role === "doctor" || windows.some((window) => window.from <= now && now < window.until))) {
    return "The consultation availability changed. Please try again.";
  }
  if (windows.some((window) => now < window.from)) return "Your consultation time has not started yet.";
  if (windows.length) return "Your consultation time has expired.";
  return "This appointment does not have a valid consultation time.";
}

module.exports = { consultationWindow, eligibleAppointments, explainChatIneligibility };
