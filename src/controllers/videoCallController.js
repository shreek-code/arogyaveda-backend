const { randomUUID } = require("node:crypto");
const mongoose = require("mongoose");
const { RtcTokenBuilder, RtcRole } = require("agora-token");
const VideoCall = require("../models/VideoCall");
const { eligibleAppointments, explainChatIneligibility } = require("../utils/videoEligibility");

const ringMilliseconds = 45000;
const tokenSeconds = 120;
// Bound doctor-initiated sessions independently of the appointment schedule.
const doctorSessionMilliseconds = 105 * 60000;
const summaryFields = "appointmentId callerId receiverId callType status active expiresAt acceptedAt endedAt endedBy endReason duration createdAt updatedAt";
let indexes;

function credentials() {
  const appId = process.env.AGORA_APP_ID?.trim();
  const certificate = process.env.AGORA_APP_CERTIFICATE?.trim();
  const valid = (value) => /^[a-f\d]{32}$/i.test(value || "") && !/^(.)\1{31}$/i.test(value) && !/^0123456789abcdef/i.test(value);
  return valid(appId) && valid(certificate) ? { appId, certificate } : null;
}

function scope(user) {
  return {
    participants: user._id,
    ...(user.role === "doctor" ? { organizationId: user.organizationId || null } : {}),
  };
}

function sessionEligibility(user, call) {
  const isCaller = String(call.callerId) === String(user._id);
  const doctorInitiated = user.role === "doctor" ? isCaller : !isCaller;
  return eligibleAppointments(user, {
    appointmentId: call.appointmentId,
    recipientId: isCaller ? call.receiverId : call.callerId,
  }, call.callType, { doctorInitiated });
}

function publicCall(call) {
  const fields = summaryFields.split(" ");
  return Object.fromEntries([["_id", call._id], ...fields.map((field) => [field, call[field]])]);
}

function notify(io, call) {
  const event = call.status === "ringing" ? "videoCall:incoming" : "videoCall:" + call.status;
  if (call.status === "ringing") {
    io?.to(String(call.receiverId?._id || call.receiverId)).emit(event, publicCall(call));
    return;
  }
  for (const user of [call.callerId, call.receiverId]) {
    io?.to(String(user?._id || user)).emit(event, publicCall(call));
  }
}

const profile = (query) => query.populate("callerId receiverId", "name avatar");

function failure(res, status, message) {
  return res.status(status).json({ success: false, message });
}

async function finish(filter, status, reason, actor, io, acceptedAt) {
  const now = new Date();
  const update = {
    status, active: false, endedAt: now, endReason: reason,
    duration: acceptedAt ? Math.max(0, Math.floor((now - acceptedAt) / 1000)) : 0,
  };
  if (actor) update.endedBy = actor;
  const call = await VideoCall.findOneAndUpdate(filter, { $set: update }, { new: true });
  if (call) notify(io, call);
  return call;
}

async function expireCalls(io) {
  const deadline = new Date();
  const calls = await VideoCall.find({ active: true, expiresAt: { $lte: deadline } }).select("status acceptedAt").limit(100);
  await Promise.all(calls.map((call) => finish(
    { _id: call._id, active: true, expiresAt: { $lte: deadline }, status: call.status },
    call.status === "ringing" ? "missed" : "ended", "timeout", null, io, call.acceptedAt,
  )));
}

async function closeDisconnected(io, userId) {
  if ((await io.in(userId).fetchSockets()).length) return;
  const call = await VideoCall.findOne({ participants: userId, active: true });
  if (call) await finish({ _id: call._id, active: true, status: call.status },
    call.status === "ringing" ? "missed" : "ended", "disconnected", null, io, call.acceptedAt);
}

async function eligibility(req, res, next) {
  try {
    const source = req.query.source === "appointment" ? "appointment" : "chat";
    const { recipientId, appointmentId } = req.query;
    if ([recipientId, appointmentId].some((value) => value !== undefined && !mongoose.isObjectIdOrHexString(value))) {
      return failure(res, 400, "Invalid video consultation selection.");
    }
    const data = (await eligibleAppointments(req.user, { recipientId, appointmentId }, source)).map(({ appointment }) => ({
      appointmentId: appointment._id,
      recipientId: req.user.role === "doctor" ? appointment.patient : appointment.doctor,
    }));
    const message = !data.length && source === "chat" && recipientId && req.query.explain === "true"
      ? await explainChatIneligibility(req.user, recipientId) : undefined;
    return res.json({ success: true, data, ...(message ? { message } : {}) });
  } catch (error) { return next(error); }
}

async function initiate(req, res, next) {
  try {
    const { appointmentId, recipientId, source = "chat" } = req.body;
    if (!["chat", "appointment"].includes(source) ||
        (source === "appointment" ? !mongoose.isObjectIdOrHexString(appointmentId) : !mongoose.isObjectIdOrHexString(recipientId)) ||
        [appointmentId, recipientId].some((id) => id !== undefined && !mongoose.isObjectIdOrHexString(id))) {
      return failure(res, 400, "Choose an eligible appointment or chat contact.");
    }
    if (!credentials()) return failure(res, 503, "Video calling is not configured.");
    const [match] = await eligibleAppointments(req.user, { appointmentId, recipientId }, source);
    if (!match) {
      return failure(res, 403, source === "chat"
        ? await explainChatIneligibility(req.user, recipientId)
        : req.user.role === "doctor" ? "An authorized confirmed online appointment is required."
          : "A confirmed online appointment within its consultation window is required.");
    }
    const peerId = String(match.peer._id);
    const existing = await profile(VideoCall.findOne({ ...scope(req.user), receiverId: match.peer._id,
      callerId: req.user._id, appointmentId: match.appointment._id, status: "ringing", active: true, expiresAt: { $gt: new Date() } }));
    if (existing) return res.json({ success: true, data: publicCall(existing) });
    if (!req.io || !(await req.io.in(String(req.user._id)).fetchSockets()).length) {
      return failure(res, 409, "Your workspace is disconnected. Reconnect and try again.");
    }
    if (!(await req.io.in(peerId).fetchSockets()).length) {
      return failure(res, 409, req.user.role === "doctor" ? "The patient is currently offline." : "The doctor is currently offline.");
    }
    indexes ||= VideoCall.createIndexes().catch((error) => { indexes = null; throw error; });
    await indexes;
    await expireCalls(req.io);
    const now = Date.now();
    const eligibleUntil = match.eligibleUntil || new Date(now + doctorSessionMilliseconds);
    const call = await VideoCall.create({
      appointmentId: match.appointment._id,
      organizationId: match.appointment.organizationId || null,
      callerId: req.user._id, receiverId: match.peer._id, participants: [req.user._id, match.peer._id],
      channelName: "av_" + randomUUID().replaceAll("-", ""), callType: source,
      expiresAt: new Date(Math.min(now + ringMilliseconds, eligibleUntil.getTime())),
      eligibleUntil,
    });
    await call.populate("callerId receiverId", "name avatar");
    notify(req.io, call);
    return res.status(201).json({ success: true, data: publicCall(call) });
  } catch (error) {
    if (error.code === 11000) return failure(res, 409, "One of the participants already has an active call.");
    return next(error);
  }
}

function action(operation) {
  return async (req, res, next) => {
    try {
      const { id } = req.query;
      if (!mongoose.isObjectIdOrHexString(id)) return failure(res, 400, "Invalid call ID.");
      const filter = { ...scope(req.user), _id: id, active: true, expiresAt: { $gt: new Date() },
        status: operation === "end" ? "accepted" : "ringing" };
      if (operation === "accept" || operation === "reject") filter.receiverId = req.user._id;
      if (operation === "cancel") filter.callerId = req.user._id;
      const existing = await VideoCall.findOne(filter).select("+eligibleUntil");
      if (!existing) return failure(res, 409, "This call is no longer available for that action.");
      let call;
      if (operation === "accept") {
        const [match] = await sessionEligibility(req.user, existing);
        if (!match || !existing.eligibleUntil || String(match.peer._id) !== String(existing.callerId) ||
            String(match.appointment.organizationId || "") !== String(existing.organizationId || "")) {
          return failure(res, 403, "This consultation is no longer eligible.");
        }
        call = await profile(VideoCall.findOneAndUpdate({ ...filter, expiresAt: { $gt: new Date() } }, {
          $set: { status: "accepted", acceptedAt: new Date(), expiresAt: new Date(Math.min(existing.eligibleUntil, match.eligibleUntil || existing.eligibleUntil)) },
        }, { new: true }));
        if (call) notify(req.io, call);
      } else {
        const status = { reject: "rejected", cancel: "cancelled", end: "ended" }[operation];
        call = await finish(filter, status, status, req.user._id, req.io, existing.acceptedAt);
      }
      if (!call) return failure(res, 409, "The call state changed. Refresh and try again.");
      return res.json({ success: true, data: publicCall(call) });
    } catch (error) { return next(error); }
  };
}

async function token(req, res, next) {
  try {
    const { id } = req.query;
    if (!mongoose.isObjectIdOrHexString(id)) return failure(res, 400, "Invalid call ID.");
    const filter = { ...scope(req.user), _id: id, active: true, status: "accepted", expiresAt: { $gt: new Date() } };
    const call = await VideoCall.findOne(filter).select("+channelName");
    if (!call) return failure(res, 403, "RTC access is unavailable for this call.");
    const [match] = await sessionEligibility(req.user, call);
    const peer = String(call.callerId) === String(req.user._id) ? call.receiverId : call.callerId;
    if (!match || String(peer) !== String(match.peer._id) ||
        String(match.appointment.organizationId || "") !== String(call.organizationId || "") ||
        !await VideoCall.exists({ ...filter, expiresAt: { $gt: new Date() } })) {
      return failure(res, 403, "This consultation is no longer eligible.");
    }
    const config = credentials();
    if (!config) return failure(res, 503, "Video calling is not configured.");
    const ttl = Math.min(tokenSeconds, Math.floor((call.expiresAt.getTime() - Date.now()) / 1000));
    if (ttl < 1) return failure(res, 403, "This video call has expired.");
    const uid = req.user.role === "doctor" ? 1 : 2;
    let rtcToken;
    try {
      rtcToken = RtcTokenBuilder.buildTokenWithUid(
        config.appId, config.certificate, call.channelName, uid, RtcRole.PUBLISHER, ttl, ttl,
      );
    } catch {
      return failure(res, 503, "Video credentials could not be generated.");
    }
    if (!rtcToken) return failure(res, 503, "Video credentials could not be generated.");
    return res.set("Cache-Control", "private, no-store").json({ success: true, data: {
      appId: config.appId, channel: call.channelName, uid, token: rtcToken, expiresAt: new Date(Date.now() + ttl * 1000),
    } });
  } catch (error) { return next(error); }
}

async function get(req, res, next) {
  try {
    const { id } = req.query;
    if (id !== undefined && !mongoose.isObjectIdOrHexString(id)) return failure(res, 400, "Invalid call ID.");
    const statusFilter = id ? { _id: id } : { active: true, expiresAt: { $gt: new Date() } };
    const call = await profile(VideoCall.findOne({ ...scope(req.user), ...statusFilter }).select(summaryFields));
    if (!call && id) return failure(res, 404, "Video call not found.");
    return res.set("Cache-Control", "private, no-store").json({ success: true, data: call ? publicCall(call) : null });
  } catch (error) { return next(error); }
}

async function history(req, res, next) {
  try {
    const calls = await profile(VideoCall.find(scope(req.user)).select(summaryFields).sort({ createdAt: -1 }).limit(50));
    return res.set("Cache-Control", "private, no-store").json({ success: true, data: calls.map(publicCall) });
  } catch (error) { return next(error); }
}

module.exports = {
  eligibility, initiate, accept: action("accept"), reject: action("reject"), cancel: action("cancel"),
  end: action("end"), token, get, history, expireCalls, closeDisconnected,
};
