const assert = require("node:assert/strict");
const { test } = require("node:test");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const express = require("express");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { randomBytes } = require("node:crypto");
const User = require("../src/models/User");
const Organization = require("../src/models/Organization");

test("public doctor directory searches the full eligible catalog and returns dynamic filters", {
  skip: !process.env.AROGYAVEDA_VIDEO_TEST_MONGOD,
  timeout: 65000,
}, async (t) => {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const temp = path.resolve(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temp, "arogyaveda-directory-test-"));
  assert.match(path.relative(temp, directory), /^arogyaveda-directory-test-[a-z0-9]{6}$/i);
  const mongo = spawn(process.env.AROGYAVEDA_VIDEO_TEST_MONGOD, [
    "--dbpath", directory, "--bind_ip", "127.0.0.1", "--port", String(port),
  ], { windowsHide: true });
  const closed = new Promise((resolve) => mongo.once("close", resolve));
  let server;
  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    mongo.kill();
    await closed;
    if (path.dirname(directory) === temp) await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Local MongoDB startup timed out")), 18000);
    mongo.once("error", (error) => { clearTimeout(timer); reject(error); });
    mongo.once("close", (code) => { clearTimeout(timer); reject(Error("Local MongoDB exited " + code)); });
    mongo.stdout.on("data", (chunk) => {
      if (chunk.toString().includes("Waiting for connections")) { clearTimeout(timer); resolve(); }
    });
  });
  await mongoose.connect("mongodb://127.0.0.1:" + port + "/directory_test", { serverSelectionTimeoutMS: 10000 });
  const org = (slug, status) => ({ name: slug, slug, status, organizationType: "clinic",
    ownerName: "Fixture owner", ownerEmail: slug + "@example.test" });
  const [active, another, inactive, suspended] = await Organization.create([
    org("first", "active"), org("second", "active"), org("inactive", "inactive"), org("suspended", "suspended"),
  ]);
  const doctor = (key, fields = {}) => ({ name: "Fixture " + key, email: key + "@example.test",
    role: "doctor", password: "fixture-password", languages: [], ...fields });
  const [old, peer, hidden, disabled, orphan, suspendedDoctor, legacy] = await User.insertMany([
    doctor("old", { name: "Ananya [Care]", specialty: " Panchakarma ", clinicName: "Lotus Clinic",
      qualification: "BAMS", languages: [" HI ", "Odia"], language: "Gujarati", organizationId: active._id,
      createdAt: new Date("2000-01-01") }),
    doctor("peer", { specialty: "panchakarma", languages: ["Hindi"], organizationId: another._id }),
    doctor("hidden", { specialty: "Hidden Specialty", languages: ["Hidden Language"], organizationId: inactive._id }),
    doctor("disabled", { status: "inactive" }),
    doctor("orphan", { organizationId: new mongoose.Types.ObjectId() }),
    doctor("suspended", { organizationId: suspended._id }),
    doctor("legacy", { specialty: "Custom discipline", languages: ["Marathi"] }),
    ...Array.from({ length: 101 }, (_, i) => doctor("new" + i)),
  ]);

  const app = express();
  app.use(express.json());
  app.use("/doctors", require("../src/routes/doctorRoute"));
  app.use("/appointments", require("../src/routes/appointmentRoute"));
  app.use("/organization", require("../src/routes/organizationRoute"));
  app.use((error, req, res, next) => res.status(500).json({ message: error.message }));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const root = "http://127.0.0.1:" + server.address().port + "/doctors";
  async function get(suffix = "") {
    const result = await fetch(root + suffix);
    return { status: result.status, body: await result.json() };
  }

  const directoryPage = await get("?includeFilters=true&limit=3");
  assert.equal(directoryPage.status, 200, directoryPage.body.message);
  assert.equal(directoryPage.body.count, 3);
  assert.equal(directoryPage.body.pagination.total, 104);
  assert.deepEqual(directoryPage.body.filters.specialties, ["Custom discipline", "Panchakarma"]);
  assert.deepEqual(directoryPage.body.filters.languages, ["Hindi", "Marathi", "Odia"]);
  const secondPage = await get("?limit=3&page=2");
  assert.ok(secondPage.body.data.every((row) => !directoryPage.body.data.some((first) => first._id === row._id)));
  const defaults = await get();
  assert.equal(defaults.body.count, 100);
  assert.equal(defaults.body.data.some((row) => row._id === String(old._id)), false);

  const matches = await get("?q=ANANYA%20%5B&specialty=panchakarma&language=Hindi&exactFilters=true");
  assert.deepEqual(matches.body.data.map((row) => row._id), [String(old._id)]);
  assert.equal(matches.body.data[0].password, undefined);
  assert.equal(matches.body.data[0].organizationId, undefined);
  assert.equal((await get("?q=Lotus")).body.count, 1);
  assert.equal((await get("?q=BAMS")).body.count, 1);
  assert.equal((await get("?q=odia")).body.count, 1);
  assert.equal((await get("?specialty=Pancha")).body.count, 2);
  assert.equal((await get("?specialty=Pancha&exactFilters=true")).body.count, 0);
  assert.deepEqual(new Set((await get("?language=hi&exactFilters=true")).body.data.map((row) => row._id)),
    new Set([String(old._id), String(peer._id)]));
  assert.equal((await get("?language=Gujarati&exactFilters=true")).body.count, 0);
  assert.equal((await get("?q=%2E%2A")).body.count, 0);
  assert.equal((await get("?q%5Bx%5D=y")).status, 400);
  assert.equal((await get("?limit=101")).status, 400);
  assert.equal((await get("?q=" + "x".repeat(121))).status, 400);

  assert.equal((await get("/" + legacy._id)).status, 200);
  for (const excluded of [hidden, disabled, orphan, suspendedDoctor]) {
    assert.equal((await get("/" + excluded._id)).status, 404);
  }
  assert.equal((await get("/not-an-id")).status, 404);

  await User.updateOne({ _id: peer._id }, { $set: { specialty: "New specialty", languages: ["Bengali"] } });
  const updated = (await get("?includeFilters=true&limit=1")).body.filters;
  assert.ok(updated.specialties.includes("New specialty"));
  assert.ok(updated.languages.includes("Bengali"));

  await t.test("OPD discovery, booking, details and management respect availability and tenancy", async () => {
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = randomBytes(32).toString("hex");
    t.after(() => {
      if (previousSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = previousSecret;
    });
    const createAccount = (name, role, organizationId, permissions = []) => User.create({
      name, role, organizationId, permissions, email: name + "@example.test", password: "fixture-password",
    });
    const [patient, stranger, admin, otherAdmin, reader, manager, unassignedStaff] = await Promise.all([
      createAccount("opd-patient", "patient"),
      createAccount("opd-stranger", "patient"),
      createAccount("opd-admin", "clinic_admin", active._id),
      createAccount("other-admin", "clinic_admin", another._id),
      createAccount("opd-reader", "staff", active._id, ["appointments.view"]),
      createAccount("opd-manager", "staff", active._id, ["appointments.manage"]),
      createAccount("opd-unassigned-staff", "staff", active._id),
    ]);
    const base = root.slice(0, -"/doctors".length);
    async function request(url, user, method = "GET", body) {
      const response = await fetch(base + url, {
        method,
        headers: { "Content-Type": "application/json",
          Authorization: "Bearer " + jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    }
    const doctorPath = "/doctors/" + old._id;
    assert.equal((await request(doctorPath, otherAdmin, "PATCH", { opdAvailable: false })).status, 404);
    assert.equal((await request(doctorPath, admin, "PATCH", { opdAvailable: "false" })).status, 400);
    assert.equal((await request(doctorPath, admin, "PATCH", { opdAvailable: false })).body.data.opdAvailable, false);
    const managed = await request("/organization/getDoctors", admin);
    assert.equal(managed.body.data.find((row) => row._id === String(old._id)).opdAvailable, false);
    assert.equal((await request("/doctors/profile/me", old, "PATCH", { opdAvailable: true })).body.data.opdAvailable, false);
    const visit = { doctorId: String(old._id), type: "opd", date: "2030-01-01",
      time: "10:00 AM", reason: "Fixture OPD reason" };
    assert.equal((await request("/appointments", patient, "POST", visit)).status, 409);
    assert.equal((await request("/appointments", patient, "POST", { ...visit, type: "online" })).body.data.type, "online");
    assert.equal((await request(doctorPath, admin, "PATCH", { opdAvailable: true })).body.data.opdAvailable, true);
    const created = await request("/doctors", admin, "POST", {
      name: "Fixture disabled service", email: "opd-create@example.test", password: "fixture-password",
      specialty: "Distinct unavailable specialty", qualification: "BAMS", opdAvailable: false,
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.opdAvailable, false);
    await Organization.updateOne({ _id: another._id }, { $pull: { enabledModules: "opd" } });
    assert.equal((await request("/appointments", patient, "POST", { ...visit, doctorId: String(peer._id) })).status, 409);
    assert.equal((await get("/" + peer._id)).body.data.opdAvailable, false);
    assert.equal((await request("/appointments", patient, "POST", { ...visit, doctorId: String(hidden._id) })).status, 404);
    assert.equal((await request("/appointments", patient, "POST", { ...visit, doctorId: String(suspendedDoctor._id) })).status, 404);
    assert.equal((await get("?service=opd&includeFilters=true&limit=1")).body.filters.specialties.includes("New specialty"), false);
    const eligible = await get("?service=opd&q=Ananya&specialty=panchakarma&language=Hindi&exactFilters=true");
    assert.deepEqual(eligible.body.data.map((row) => row._id), [String(old._id)]);
    assert.equal((await get("?service=opd&q=legacy")).body.data[0].opdAvailable, true);
    assert.equal((await request("/appointments", patient, "POST", { ...visit, doctorId: String(legacy._id) })).status, 201);

    const booked = await request("/appointments", patient, "POST", visit);
    assert.equal(booked.status, 201, JSON.stringify(booked.body));
    assert.equal(booked.body.data.type, "opd");
    assert.equal(booked.body.data.organizationId, String(active._id));
    const appointment = booked.body.data._id;
    const update = "/appointments/" + appointment;
    const detail = "/appointments?id=" + appointment;
    const collection = "/appointments?type=opd&page=1";
    assert.equal((await request(collection, old)).body.data[0].reason, visit.reason);
    assert.equal((await request(collection, peer)).body.count, 0);
    assert.equal((await request(detail, stranger)).body.count, 0);
    assert.equal((await request(collection, otherAdmin)).body.count, 0);
    assert.equal((await request(detail, admin)).body.data[0].reason, undefined);
    assert.equal((await request(collection, unassignedStaff)).status, 403);
    assert.equal((await request(collection, reader)).body.count, 1);
    assert.equal((await request(update, reader, "PATCH", { status: "confirmed" })).status, 403);
    assert.equal((await request(update, otherAdmin, "PATCH", { status: "confirmed" })).status, 404);
    assert.equal((await request(update, peer, "PATCH", { status: "confirmed" })).status, 404);
    assert.equal((await request(update, manager, "PATCH", { status: "confirmed" })).status, 200);
    const patientDetail = (await request(detail, patient)).body.data[0];
    assert.equal(patientDetail.status, "confirmed");
    assert.equal(patientDetail.opdLocation.name, active.name);
    assert.equal(patientDetail.doctor._id, String(old._id));
    assert.equal((await request(update, admin, "PATCH", { status: "completed" })).status, 200);
    assert.equal((await request(collection + "&status=completed", old)).body.count, 1);
    assert.equal((await request(update + "/cancel", patient, "PATCH", {})).status, 400);
    const pending = (await request("/appointments", patient, "POST", visit)).body.data._id;
    assert.equal((await request("/appointments/" + pending + "/cancel", patient, "PATCH", {})).body.data.status, "cancelled");
    assert.equal((await request(collection + "&status=cancelled", patient)).body.count, 1);
  });
});
