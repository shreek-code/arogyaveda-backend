const assert = require("node:assert/strict");
const { test } = require("node:test");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { Server } = require("socket.io");
const { io: client } = require("../../frontend/node_modules/socket.io-client");
const Appointment = require("../src/models/Appointment");
const Organization = require("../src/models/Organization");
const User = require("../src/models/User");
const VideoCall = require("../src/models/VideoCall");
const router = require("../src/routes/videoCallRoute");
const { consultationWindow } = require("../src/utils/videoEligibility");
const { expireCalls } = require("../src/controllers/videoCallController");

test("consultation window validates wall time and uses India time", () => {
  const date = new Date("2030-01-01T00:00:00Z");
  const { from, until } = consultationWindow(date, "10:00 AM");
  assert.equal(new Date(from).toISOString(), "2030-01-01T04:15:00.000Z");
  assert.equal(new Date(until).toISOString(), "2030-01-01T06:00:00.000Z");
  assert.equal(consultationWindow(date, "24:00"), null);
  assert.equal(consultationWindow(date, "10:80"), null);
  assert.equal(consultationWindow(date, "noon"), null);
});

function socketEvent(socket, name) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(name, handler);
      reject(Error("Expected event: " + name));
    }, 5000);
    function handler(payload) {
      clearTimeout(timer);
      resolve(payload);
    }
    socket.once(name, handler);
  });
}

test("video authorization, calls, private signaling, and signed token lifecycle", {
  skip: !process.env.AROGYAVEDA_VIDEO_TEST_MONGOD,
  timeout: 45000,
}, async (t) => {
  // Launch a fresh, localhost-only database. Do not load application environment files.
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const temp = path.resolve(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temp, "arogyaveda-rtc-test-"));
  assert.match(path.relative(temp, directory), /^arogyaveda-rtc-test-[a-z0-9]{6}$/i);
  const mongo = spawn(process.env.AROGYAVEDA_VIDEO_TEST_MONGOD,
    ["--dbpath", directory, "--bind_ip", "127.0.0.1", "--port", String(port)], { windowsHide: true });
  const closed = new Promise((resolve) => mongo.once("close", resolve));
  const sockets = [];
  let io;
  t.after(async () => {
    sockets.forEach((socket) => socket.disconnect());
    if (io) await io.close();
    await mongoose.disconnect();
    mongo.kill();
    await closed;
    if (path.dirname(directory) === temp) await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Isolated MongoDB startup timed out")), 12000);
    mongo.once("error", (error) => { clearTimeout(timer); reject(error); });
    mongo.once("close", (code) => { clearTimeout(timer); reject(Error("Isolated MongoDB exited " + code)); });
    mongo.stdout.on("data", (data) => {
      if (data.toString().includes("Waiting for connections")) { clearTimeout(timer); resolve(); }
    });
  });
  await mongoose.connect("mongodb://127.0.0.1:" + port + "/rtc_test", { serverSelectionTimeoutMS: 5000 });
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  process.env.AGORA_APP_ID = randomBytes(16).toString("hex");
  process.env.AGORA_APP_CERTIFICATE = randomBytes(16).toString("hex");

  const [org, otherOrg] = await Organization.create(["a", "b"].map((slug) => ({
    slug, name: "Clinic " + slug, organizationType: "clinic", ownerName: slug, ownerEmail: slug + "@example.test",
  })));
  const create = (role, name, organizationId) => User.create({
    name, role, email: name + "@example.test", password: randomBytes(12).toString("hex"), organizationId,
  });
  const [doctor, patient, otherDoctor, staff, admin, superAdmin] = await Promise.all([
    create("doctor", "doctor", org._id), create("patient", "patient"), create("doctor", "other-doctor", otherOrg._id),
    create("staff", "staff", org._id), create("admin", "admin"), create("super_admin", "owner"),
  ]);
  const india = new Date(Date.now() + 330 * 60000).toISOString();
  const booking = {
    doctor: doctor._id, patient: patient._id, organizationId: org._id, date: india.slice(0, 10), time: india.slice(11, 16),
  };
  const [appointment, cancelled, opd, mismatched] = await Appointment.create([
    { ...booking, status: "confirmed" }, { ...booking, status: "cancelled" },
    { ...booking, status: "confirmed", type: "opd" }, { ...booking, status: "confirmed", organizationId: otherOrg._id },
  ]);

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.io = io; next(); });
  app.use("/video", router);
  app.use("/auth", require("../src/routes/authRoute"));
  app.use("/doctors", require("../src/routes/doctorRoute"));
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.name + ": " + error.message }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  io = new Server(server);
  const endpoint = "http://127.0.0.1:" + server.address().port;
  const token = (user) => jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET);
  io.use((socket, next) => {
    socket.userId = jwt.verify(socket.handshake.auth.token, process.env.JWT_SECRET).id;
    next();
  });
  io.on("connection", (socket) => socket.join(socket.userId));

  async function connect(user) {
    const socket = client(endpoint, { auth: { token: token(user) }, transports: ["websocket"], autoConnect: false });
    sockets.push(socket);
    const ready = socketEvent(socket, "connect");
    socket.connect();
    await ready;
    return socket;
  }

  async function request(user, route, method = "GET", body) {
    const response = await fetch(endpoint + "/video/" + route, {
      method,
      headers: { ...(user ? { Authorization: "Bearer " + token(user) } : {}), "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  const doctorSocket = await connect(doctor);
  const otherSocket = await connect(otherDoctor);
  let unwanted = 0;
  otherSocket.on("videoCall:incoming", () => unwanted++);
  const start = (actor, selected, source = "appointment") => request(actor, "initiateVideoCall", "POST", {
    source, ...(source === "chat" ? { recipientId: String(selected._id) } : { appointmentId: String(selected._id) }),
  });
  const offline = await start(doctor, appointment);
  assert.equal(offline.status, 409);
  assert.equal(offline.body.message, "The patient is currently offline.");
  const patientSocket = await connect(patient);
  const explain = (actor, contact) => request(actor, "getVideoCallEligibility?source=chat&explain=true&recipientId=" + contact._id);
  const eligible = await explain(patient, doctor);
  assert.equal(eligible.body.data[0].recipientId, String(doctor._id));
  assert.equal((await explain(doctor, patient)).body.data[0].recipientId, String(patient._id));
  assert.equal((await explain(patient, otherDoctor)).body.message, "Video calling is unavailable for this conversation.");
  for (const [offset, expected] of [[2, "Your consultation time has not started yet."], [-2, "Your consultation time has expired."]]) {
    const shifted = new Date(Date.parse(booking.date) + offset * 86400000);
    await Appointment.updateOne({ _id: appointment._id }, { date: shifted });
    const result = await explain(patient, doctor);
    assert.deepEqual(result.body.data, []);
    assert.equal(result.body.message, expected);
  }
  for (const [offset, expected] of [[3, "Your consultation time has not started yet."], [-3, "Your consultation time has expired."]]) {
    const shifted = new Date(Date.parse(booking.date) + offset * 86400000);
    await Appointment.updateOne({ _id: appointment._id }, { date: shifted });
    assert.equal((await explain(doctor, patient)).body.data[0].appointmentId, String(appointment._id));
    const denied = await request(patient, "initiateVideoCall", "POST", {
      source: "chat", recipientId: String(doctor._id), role: "doctor",
      callerId: String(doctor._id), doctorInitiated: true, organizationId: String(org._id),
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.message, expected);

    const incomingOutsideWindow = socketEvent(patientSocket, "videoCall:incoming");
    const result = offset > 0 ? await start(doctor, patient, "chat") : await start(doctor, appointment);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const callId = result.body.data._id;
    assert.equal((await incomingOutsideWindow)._id, callId);
    assert.equal((await request(otherDoctor, "acceptVideoCall?id=" + callId, "PUT")).status, 409);
    const acceptedOutsideWindow = await request(patient, "acceptVideoCall?id=" + callId, "PUT");
    assert.equal(acceptedOutsideWindow.status, 200);
    const deadline = Date.parse(acceptedOutsideWindow.body.data.expiresAt);
    assert.ok(deadline > Date.now() && deadline <= Date.now() + 105 * 60000);
    await expireCalls(io);
    for (const participant of [doctor, patient]) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const access = await request(participant, "generateVideoCallToken?id=" + callId, "POST");
        assert.equal(access.status, 200);
        assert.match(access.body.data.token, /^007/);
        assert.ok(Date.parse(access.body.data.expiresAt) > Date.now());
        assert.ok(Date.parse(access.body.data.expiresAt) <= Date.now() + 120000);
      }
    }
    assert.equal((await request(doctor, "endVideoCall?id=" + callId, "PUT")).status, 200);
    assert.equal((await request(patient, "generateVideoCallToken?id=" + callId, "POST")).status, 403);
  }
  await Appointment.updateOne({ _id: appointment._id }, { date: booking.date });
  await Organization.updateOne({ _id: org._id }, { $pull: { enabledModules: "chat" } });
  assert.equal((await explain(doctor, patient)).body.message, "Video consultation is unavailable for this organization.");
  await Organization.updateOne({ _id: org._id }, { $addToSet: { enabledModules: "chat" } });
  for (const ineligible of [cancelled, opd, mismatched]) assert.equal((await start(doctor, ineligible)).status, 403);
  assert.equal((await start(otherDoctor, appointment)).status, 403);

  const incoming = socketEvent(patientSocket, "videoCall:incoming");
  const initiated = await start(doctor, appointment);
  assert.equal(initiated.status, 201, JSON.stringify(initiated.body));
  const id = initiated.body.data._id;
  assert.equal((await incoming)._id, id);
  assert.equal(unwanted, 0);
  assert.equal((await start(doctor, appointment)).body.data._id, id);
  assert.equal((await start(patient, doctor, "chat")).status, 409);
  assert.equal(await VideoCall.countDocuments({ active: true }), 1);
  assert.equal((await request(doctor, "acceptVideoCall?id=" + id, "PUT")).status, 409);
  for (const actor of [null, staff, admin, superAdmin, otherDoctor, doctor]) {
    assert.equal((await request(actor, "generateVideoCallToken?id=" + id, "POST")).status, actor ? 403 : 401);
  }
  const accepted = socketEvent(doctorSocket, "videoCall:accepted");
  assert.equal((await request(patient, "acceptVideoCall?id=" + id, "PUT")).status, 200);
  assert.equal((await accepted).status, "accepted");
  const tokens = await Promise.all([doctor, patient].map((actor) => request(actor, "generateVideoCallToken?id=" + id, "POST")));
  for (const result of tokens) {
    assert.equal(result.status, 200);
    assert.match(result.body.data.token, /^007/);
    assert.equal(JSON.stringify(result.body).includes(process.env.AGORA_APP_CERTIFICATE), false);
  }
  assert.equal(tokens[0].body.data.channel, tokens[1].body.data.channel);
  assert.notEqual(tokens[0].body.data.uid, tokens[1].body.data.uid);
  await Appointment.updateOne({ _id: appointment._id }, { date: new Date(Date.parse(booking.date) - 86400000) });
  await expireCalls(io);
  assert.equal((await request(patient, "generateVideoCallToken?id=" + id, "POST")).status, 200);
  assert.equal((await request(doctor, "generateVideoCallToken?id=" + id, "POST")).status, 200);
  await Appointment.updateOne({ _id: appointment._id }, { date: booking.date });
  const ended = socketEvent(doctorSocket, "videoCall:ended");
  assert.equal((await request(patient, "endVideoCall?id=" + id, "PUT")).status, 200);
  assert.equal((await ended).active, false);
  assert.equal((await request(patient, "generateVideoCallToken?id=" + id, "POST")).status, 403);
  assert.equal((await request(otherDoctor, "getVideoCallById?id=" + id)).status, 404);
  assert.equal((await request(otherDoctor, "getVideoCallHistory")).body.data.length, 0);

  const patientStart = await start(patient, doctor, "chat");
  assert.equal(patientStart.status, 201);
  assert.equal((await request(doctor, "rejectVideoCall?id=" + patientStart.body.data._id, "PUT")).status, 200);
  const patientCall = await start(patient, appointment);
  assert.equal(patientCall.status, 201);
  const patientCallId = patientCall.body.data._id;
  const patientAccepted = await request(doctor, "acceptVideoCall?id=" + patientCallId, "PUT");
  assert.equal(patientAccepted.status, 200);
  assert.equal(Date.parse(patientAccepted.body.data.expiresAt), consultationWindow(booking.date, booking.time).until);
  await Appointment.updateOne({ _id: appointment._id }, { date: new Date(Date.parse(booking.date) - 86400000) });
  assert.equal((await request(doctor, "generateVideoCallToken?id=" + patientCallId, "POST")).status, 403);
  assert.equal((await request(patient, "generateVideoCallToken?id=" + patientCallId, "POST")).status, 403);
  assert.equal((await request(doctor, "endVideoCall?id=" + patientCallId, "PUT")).status, 200);
  await Appointment.updateOne({ _id: appointment._id }, { date: booking.date });
  const next = await start(doctor, appointment);
  assert.equal((await request(doctor, "cancelVideoCall?id=" + next.body.data._id, "PUT")).status, 200);
  const ringing = await start(doctor, appointment);
  await VideoCall.updateOne({ _id: ringing.body.data._id }, { expiresAt: new Date(Date.now() - 1000) });
  const missed = socketEvent(patientSocket, "videoCall:missed");
  await expireCalls(io);
  assert.equal((await missed).status, "missed");

  await t.test("profile images, password changes, and clinic resets use the same isolated accounts", async () => {
    const bcrypt = require("bcryptjs");
    const [owner, otherOwner] = await Promise.all([
      create("clinic_admin", "profile-admin", org._id), create("clinic_admin", "other-profile-admin", otherOrg._id),
    ]);
    const old = "fixture-old-password";
    await User.updateMany({ _id: { $in: [patient._id, doctor._id] } }, { password: await bcrypt.hash(old, 4) });
    const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
    const { deflateSync } = require("node:zlib");
    // Build a valid tiny PNG without external fixture dependencies.
    function chunk(kind, data) {
      const bytes = Buffer.concat([Buffer.from(kind), data]);
      let crc = 0xffffffff;
      for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
      }
      const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
      const check = Buffer.alloc(4); check.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
      return Buffer.concat([size, bytes, check]);
    }
    const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 2;
    const image = Buffer.concat([pngSignature, chunk("IHDR", header),
      chunk("IDAT", deflateSync(Buffer.from([0, 18, 160, 90]))), chunk("IEND", Buffer.alloc(0))]);
    const call = (actor, url, method = "GET", body, options = {}) => fetch(endpoint + url, {
      method, headers: {
        ...(actor || options.token ? { Authorization: "Bearer " + (options.token || token(actor)) } : {}),
        "Content-Type": options.type || "application/json",
      }, body: Buffer.isBuffer(body) ? body : body && JSON.stringify(body),
    });
    const upload = (actor, url, body = image) => call(actor, url, "POST", body, { type: "image/png" });
    const ownImage = "/auth/uploadProfileImage?fileName=profile.png";
    const doctorImage = "/doctors/uploadDoctorProfileImage?fileName=profile.png&id=" + doctor._id;
    assert.equal((await upload(otherOwner, doctorImage)).status, 404);
    assert.equal((await upload(staff, doctorImage)).status, 403);
    assert.equal((await upload(patient, ownImage, Buffer.from("damaged"))).status, 400);
    assert.equal((await upload(patient, ownImage, Buffer.alloc(2 * 1024 * 1024 + 1))).status, 413);
    const patientUpload = await upload(patient, ownImage + "&id=" + doctor._id);
    assert.equal(patientUpload.status, 200);
    const patientAvatar = (await patientUpload.json()).data.avatar;
    assert.ok(patientAvatar.includes(String(patient._id)));
    assert.equal((await call(null, patientAvatar)).status, 404);
    assert.equal((await call(otherDoctor, patientAvatar)).status, 404);
    assert.deepEqual(Buffer.from(await (await call(doctor, patientAvatar)).arrayBuffer()), image);
    const doctorUpload = await upload(owner, doctorImage);
    assert.equal(doctorUpload.status, 200);
    const doctorAvatar = (await doctorUpload.json()).data.avatar;
    assert.equal((await (await call(null, "/doctors/" + doctor._id)).json()).data.avatar, doctorAvatar);
    assert.deepEqual(Buffer.from(await (await call(null, doctorAvatar)).arrayBuffer()), image);
    const replaced = (await (await upload(doctor, ownImage)).json()).data.avatar;
    assert.notEqual(replaced, doctorAvatar);
    assert.equal((await call(null, doctorAvatar)).status, 404);
    assert.equal((await call(patient, "/auth/removeProfileImage", "DELETE")).status, 200);
    assert.equal((await call(patient, patientAvatar)).status, 404);
    assert.equal((await call(null, replaced)).status, 200);
    assert.equal((await call(owner, "/doctors/removeDoctorProfileImage?id=" + doctor._id, "DELETE")).status, 200);
    assert.equal((await call(null, replaced)).status, 404);

    const passwordChange = "/auth/changePassword";
    const newPassword = "fixture-new-password";
    const payload = { currentPassword: old, newPassword, confirmPassword: newPassword };
    assert.equal((await call(patient, passwordChange, "PUT", { ...payload, currentPassword: "wrong" })).status, 400);
    assert.equal((await call(patient, passwordChange, "PUT", { ...payload, confirmPassword: "mismatch" })).status, 400);
    assert.equal((await call(patient, passwordChange, "PUT", { ...payload, newPassword: "short", confirmPassword: "short" })).status, 400);
    const revoked = socketEvent(patientSocket, "auth:sessionRevoked");
    const updated = await call(patient, passwordChange, "PUT", payload);
    assert.equal(updated.status, 200);
    assert.equal(JSON.stringify(await updated.json()).includes(newPassword), false);
    await revoked;
    assert.equal((await call(patient, "/auth/me")).status, 401);
    const login = (actor, password) => call(null, "/auth/login", "POST", { email: actor.email, password });
    assert.equal((await login(patient, old)).status, 401);
    const signedIn = await (await login(patient, newPassword)).json();
    assert.equal(signedIn.user.password, undefined);
    assert.equal(signedIn.user.sessionVersion, undefined);
    assert.equal((await call(null, "/auth/me", "GET", undefined, { token: signedIn.token })).status, 200);

    assert.equal((await call(doctor, passwordChange, "PUT", payload)).status, 200);
    const doctorLogin = await (await login(doctor, newPassword)).json();
    const reset = "/doctors/resetDoctorPassword?id=" + doctor._id;
    const resetPassword = "fixture-reset-password";
    const resetPayload = { newPassword: resetPassword, confirmPassword: resetPassword };
    assert.equal((await call(otherOwner, reset, "PUT", resetPayload)).status, 404);
    assert.equal((await call(staff, reset, "PUT", resetPayload)).status, 403);
    assert.equal((await call(owner, "/doctors/resetDoctorPassword?id=" + patient._id, "PUT", resetPayload)).status, 404);
    assert.equal((await call(owner, reset, "PUT", resetPayload)).status, 200);
    assert.equal((await call(null, "/auth/me", "GET", undefined, { token: doctorLogin.token })).status, 401);
    assert.equal((await login(doctor, newPassword)).status, 401);
    assert.equal((await login(doctor, resetPassword)).status, 200);
    const persisted = await User.findById(doctor._id).select("+password");
    assert.equal(persisted.role, "doctor");
    assert.equal(String(persisted.organizationId), String(org._id));
    assert.equal(await bcrypt.compare(resetPassword, persisted.password), true);
  });
});
