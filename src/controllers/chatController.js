const mongoose = require("mongoose");
const ChatMessage = require("../models/ChatMessage");
const User = require("../models/User");
const Appointment = require("../models/Appointment");

// Patient sees doctors they have appointments with.
// Doctor sees patients who have appointments with that doctor.
module.exports.contacts = async (req,
res,
next) => {
  try {
    if (!["patient",
    "doctor"].includes(req.user.role)) {
      return res.status(403).json({ success: false,
        message: "Chat is available only for patients and doctors." });
    }

  const appointmentFilter = req.user.role === "patient"
  ? { patient: req.user._id }
  : { doctor: req.user._id };
  const appointments = await Appointment.find(appointmentFilter).select("patient doctor");

  const contactIds = appointments.map((item) => (
  req.user.role === "patient" ? item.doctor : item.patient
  ));
  const uniqueIds = [...new Set(contactIds.map(String))];

  const data = await User.find({
    _id: { $in: uniqueIds },
    role: req.user.role === "patient" ? "doctor" : "patient",
    status: "active",
  })
.select("name role avatar specialty city")
.sort({ name: 1 });

return res.json({ success: true,
  count: data.length,
  data });
} catch (error) {
return next(error);
}
};

// Check that a patient and doctor have an appointment together.
async function checkConversationAccess(currentUser,
otherUserId) {
  if (!mongoose.Types.ObjectId.isValid(otherUserId)) {
    return false;
  }

const otherUser = await User.findById(otherUserId).select("role status");
if (!otherUser || otherUser.status !== "active") {
  return false;
}

const validPair = (currentUser.role === "patient" && otherUser.role === "doctor")
|| (currentUser.role === "doctor" && otherUser.role === "patient");

if (!validPair) {
  return false;
}

const appointmentFilter = currentUser.role === "patient"
? { patient: currentUser._id,
  doctor: otherUser._id }
: { patient: otherUser._id,
  doctor: currentUser._id };

return Appointment.exists(appointmentFilter);
}

module.exports.list = async (req,
res,
next) => {
  try {
    const otherUserId = req.query.withUser;
    if (!otherUserId) {
      return res.status(400).json({ success: false,
        message: "withUser is required." });
    }

  const allowed = await checkConversationAccess(req.user,
  otherUserId);
  if (!allowed) {
    return res.status(403).json({ success: false,
      message: "You can chat only with a patient/doctor linked through an appointment." });
  }

const data = await ChatMessage.find({
  $or: [
  { sender: req.user._id,
    recipient: otherUserId },
  { sender: otherUserId,
    recipient: req.user._id },
  ],
})
.populate("sender",
"name role")
.populate("recipient",
"name role")
.sort({ createdAt: 1 })
.limit(500);

return res.json({ success: true,
  count: data.length,
  data });
} catch (error) {
return next(error);
}
};

module.exports.send = async (req,
res,
next) => {
  try {
    const { recipient,
      text } = req.body;
    if (!recipient || !String(text || "").trim()) {
      return res.status(400).json({ success: false,
        message: "Recipient and message are required." });
    }

  if (String(text).trim().length > 4000) {
    return res.status(400).json({ success: false,
      message: "Message cannot exceed 4000 characters." });
  }

const allowed = await checkConversationAccess(req.user,
recipient);
if (!allowed) {
  return res.status(403).json({ success: false,
    message: "You can chat only with a patient/doctor linked through an appointment." });
}

const message = await ChatMessage.create({
  sender: req.user._id,
  recipient,
  text: String(text).trim(),
});

await message.populate([
{ path: "sender",
  select: "name role" },
{ path: "recipient",
  select: "name role" },
]);

// Send to both authenticated user rooms through Socket.IO.
req.io.to(String(recipient)).emit("chat:message",
message);
req.io.to(String(req.user._id)).emit("chat:message",
message);

return res.status(201).json({ success: true,
  data: message,
  message: "Message sent successfully." });
} catch (error) {
return next(error);
}
};
