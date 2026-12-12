const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const User = require("../src/models/User");
const Appointment = require("../src/models/Appointment");
const VideoCall = require("../src/models/VideoCall");
const Organization = require("../src/models/Organization");
const OrganizationThemeImage = require("../src/models/OrganizationThemeImage");
const route = require("../src/routes/organizationRoute");

const id = (number) => number.toString(16).padStart(24, "0");
const [orgA, orgB, orgC, adminA, adminB, doctorA, staffA, patient, otherPatient,
  appointmentA, appointmentB, unrelated, platform, blocked, doctorB, doctorC, callB] = Array.from({ length: 17 }, (_, i) => id(i + 1));

function query(value) {
  return { select() { return Promise.resolve(value); } };
}

test("theme HTTP endpoints isolate tenant settings, authorized patient contexts, and raster assets", async (t) => {
  const secret = randomBytes(32).toString("hex");
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  const organizations = new Map([
    [orgA, { _id: orgA, name: "Legal A", slug: "legal-a", status: "active", enabledModules: ["doctors"], settings: { locale: "hi" } }],
    [orgB, { _id: orgB, name: "Legal B", status: "active", themeSettings: { brandName: "Brand B" } }],
    [orgC, { _id: orgC, name: "Legal C", status: "active" }],
  ]);
  const account = (_id, role, organizationId, status = "active") => ({ _id, role, organizationId, status });
  const users = [
    account(adminA, "clinic_admin", orgA), account(adminB, "clinic_admin", orgB),
    account(doctorA, "doctor", orgA), account(doctorB, "doctor", orgB), account(doctorC, "doctor", orgC), account(staffA, "staff", orgA),
    account(patient, "patient"), account(otherPatient, "patient"),
    account(platform, "super_admin"), account(blocked, "clinic_admin", orgA, "suspended"),
  ];
  const appointments = [
    { _id: appointmentA, patient, doctor: doctorA, organizationId: orgA, status: "confirmed", type: "online" },
    { _id: appointmentB, patient, doctor: doctorB, organizationId: orgB, status: "confirmed", type: "online" },
    { _id: unrelated, patient: otherPatient, doctor: doctorC, organizationId: orgC, status: "confirmed", type: "online" },
  ];
  const images = new Map();

  t.mock.method(User, "findById", (userId) => query(users.find((user) => user._id === userId)));
  t.mock.method(User, "findOne", (filter) => query(users.find((user) => user._id === filter._id && user.role === filter.role && user.status === filter.status)));
  t.mock.method(Organization, "findById", (orgId) => query(organizations.get(orgId)));
  t.mock.method(Organization, "findOne", (filter) => {
    const org = organizations.get(filter._id);
    return query(org?.status === filter.status ? org : null);
  });
  t.mock.method(Organization, "findOneAndUpdate", (filter, update, options) => {
    const org = organizations.get(filter._id);
    if (!org || org.status !== filter.status) return query(null);
    const previous = structuredClone(org);
    for (const [path, value] of Object.entries(update.$set || {})) {
      if (path === "themeSettings") org.themeSettings = value;
      else {
        assert.match(path, /^themeSettings\./);
        org.themeSettings ||= {};
        org.themeSettings[path.split(".")[1]] = value;
      }
    }
    for (const path of Object.keys(update.$unset || {})) delete org.themeSettings?.[path.split(".")[1]];
    return query(options?.new ? org : previous);
  });
  t.mock.method(Appointment, "findOne", (filter) => query(appointments.find((row) =>
    Object.entries(filter).every(([key, value]) => value?.$ne !== undefined ? row[key] !== value.$ne : row[key] === value))));
  t.mock.method(Appointment, "exists", async (filter) => appointments.some((row) =>
    row.patient === filter.patient && row.doctor === filter.doctor));
  const call = { callerId: doctorB, receiverId: patient, appointmentId: appointmentB, organizationId: orgB };
  let callActive = true;
  t.mock.method(VideoCall, "findOne", (filter) => {
    assert.equal(filter.active, true);
    assert.ok(filter.status.$in.includes("accepted"));
    assert.ok(filter.expiresAt.$gt instanceof Date);
    return query(callActive && filter._id === callB && filter.participants === patient ? call : null);
  });
  t.mock.method(OrganizationThemeImage, "create", async (data) => {
    const image = { ...data, _id: new mongoose.Types.ObjectId().toString() };
    images.set(image._id, image);
    return image;
  });
  t.mock.method(OrganizationThemeImage, "findOne", async (filter) => {
    const image = images.get(filter._id);
    return image?.organizationId === filter.organizationId ? image : null;
  });
  t.mock.method(OrganizationThemeImage, "deleteMany", async (filter) => {
    for (const imageId of filter._id.$in) {
      if (images.get(imageId)?.organizationId === filter.organizationId) images.delete(imageId);
    }
  });

  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use("/api/v1/organization", route);
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  async function request(endpoint, userId, method = "GET", body, type = "application/json") {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/v1/organization/" + endpoint, {
      method,
      headers: {
        ...(userId ? { Authorization: "Bearer " + jwt.sign({ id: userId }, secret) } : {}),
        "Content-Type": type,
      },
      body: Buffer.isBuffer(body) ? body : body && JSON.stringify(body),
    });
    const payload = response.headers.get("content-type")?.includes("application/json")
      ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, payload, contentType: response.headers.get("content-type") };
  }

  await t.test("restrict writes and reject unsupported properties and unsafe input", async () => {
    for (const who of [doctorA, staffA, patient, platform, null, blocked]) {
      const response = await request("updateOrganizationTheme", who, "PUT", { brandName: "Unauthorized" });
      assert.equal(response.status, who === null || who === blocked ? 401 : 403);
    }
    for (const invalid of [
      { primaryColor: "url(example.test)" }, { fontSize: 30 }, { fontFamily: "External font" },
      { status: "inactive" }, { organizationId: orgB }, { updatedBy: adminB }, { role: "super_admin" },
    ]) assert.equal((await request("updateOrganizationTheme", adminA, "PUT", invalid)).status, 400);
  });

  await t.test("read persisted partial settings by tenant and patient appointment", async () => {
    assert.equal((await request("getOrganizationTheme", doctorA)).payload.data.theme.customized, false);
    const response = await request("updateOrganizationTheme?id=" + orgB, adminA, "PUT", {
      brandName: "Brand A", appearanceMode: "dark", headingFontFamily: "Roboto", primaryColor: "#123ABC",
    });
    assert.equal(response.status, 200);
    assert.equal(response.payload.data.primaryColor, "#123abc");
    assert.equal((await request("updateOrganizationTheme", adminA, "PUT", { fontSize: 18 })).status, 200);
    for (const who of [adminA, doctorA, staffA, patient]) {
      const queryString = who === patient ? "?appointmentId=" + appointmentA : "";
      const result = await request("getOrganizationTheme" + queryString, who);
      assert.equal(result.payload.data.organizationName, "Legal A");
      assert.equal(result.payload.data.theme.brandName, "Brand A");
      assert.equal(result.payload.data.theme.fontSize, 18);
      assert.equal(result.payload.data.theme.updatedBy, undefined);
    }
    assert.equal((await request("getOrganizationTheme?appointmentId=" + appointmentB, patient)).payload.data.theme.brandName, "Brand B");
    for (const [doctor, brand] of [[doctorA, "Brand A"], [doctorB, "Brand B"], [doctorA, "Brand A"]]) {
      const selected = await request("getOrganizationTheme?doctorId=" + doctor, patient);
      assert.equal(selected.status, 200);
      assert.equal(selected.payload.data.theme.brandName, brand);
      assert.equal(selected.payload.data.settings, undefined);
    }
    assert.equal((await request("getOrganizationTheme?doctorId=" + doctorC, patient)).status, 403);
    assert.equal((await request("getOrganizationTheme?doctorId=" + doctorA, otherPatient)).status, 403);
    assert.equal((await request("getOrganizationTheme?doctorId=" + doctorA + "&appointmentId=" + appointmentB, patient)).status, 403);
    assert.equal((await request("getOrganizationTheme?callId=" + callB, patient)).payload.data.theme.brandName, "Brand B");
    assert.equal((await request("getOrganizationTheme?callId=" + callB, otherPatient)).status, 403);
    callActive = false;
    assert.equal((await request("getOrganizationTheme?callId=" + callB, patient)).status, 403);
    callActive = true;
    const doctorBUser = users.find((user) => user._id === doctorB);
    doctorBUser.organizationId = orgC;
    assert.equal((await request("getOrganizationTheme?callId=" + callB, patient)).status, 403);
    assert.equal((await request("getOrganizationTheme?appointmentId=" + appointmentB, patient)).status, 403);
    doctorBUser.organizationId = orgB;
    assert.equal((await request("getOrganizationTheme?appointmentId=" + unrelated, patient)).status, 403);
    assert.equal((await request("getOrganizationTheme?organizationId=" + orgA, patient)).status, 403);
    assert.equal((await request("getOrganizationTheme?appointmentId=" + appointmentA, adminB)).payload.data.theme.brandName, "Brand B");
    assert.equal(organizations.get(orgA).slug, "legal-a");
    assert.deepEqual(organizations.get(orgA).settings, { locale: "hi" });
    assert.deepEqual(organizations.get(orgC), { _id: orgC, name: "Legal C", status: "active" });
  });

  await t.test("upload, replace, read, and remove logo only within the verified tenant", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGMUWhDFwMDAxMDAwMDAAAAMcgEQA4dfrwAAAABJRU5ErkJggg==", "base64");
    const upload = (who, name = "logo.png", data = png, type = "image/png", slot = "logo") =>
      request("uploadOrganizationLogo?fileName=" + name + "&slot=" + slot, who, "POST", data, type);
    assert.equal((await upload(doctorA)).status, 403);
    assert.equal((await upload(adminA, "logo.svg")).status, 400);
    assert.equal((await upload(adminA, "logo.png", Buffer.from("not an image"))).status, 400);
    assert.equal((await upload(adminA, "logo.webp", png, "image/webp")).status, 400);
    assert.equal((await upload(adminA, "large.png", Buffer.alloc(2 * 1024 * 1024 + 1))).status, 413);
    const first = await upload(adminA);
    assert.equal(first.status, 201);
    const dark = await upload(adminA, "logo.png", png, "image/png", "darkLogo");
    assert.equal(dark.status, 201);
    const replaced = await upload(adminA);
    assert.equal(replaced.status, 201);
    assert.equal(images.has(first.payload.data.imageId), false);
    assert.equal(images.has(dark.payload.data.imageId), true);
    for (const who of [doctorA, staffA, patient]) {
      const result = await request("getOrganizationLogo" + (who === patient ? "?appointmentId=" + appointmentA : ""), who);
      assert.equal(result.status, 200);
      assert.equal(result.contentType, "image/png");
      assert.deepEqual(result.payload, png);
    }
    assert.equal((await request("getOrganizationLogo?doctorId=" + doctorA, patient)).contentType, "image/png");
    assert.equal((await request("getOrganizationLogo?doctorId=" + doctorA, otherPatient)).status, 403);
    assert.equal((await request("getOrganizationLogo?organizationId=" + orgA, adminB)).status, 404);
    assert.equal((await request("getOrganizationLogo?appointmentId=" + unrelated, patient)).status, 403);
    assert.equal((await request("removeOrganizationLogo", staffA, "DELETE")).status, 403);
    assert.equal((await request("removeOrganizationLogo?id=" + orgB, adminA, "DELETE")).status, 200);
    assert.equal(images.has(replaced.payload.data.imageId), false);
    assert.equal((await request("getOrganizationLogo", adminA)).status, 404);
    assert.equal((await request("resetOrganizationTheme?id=" + orgB, adminA, "PUT")).payload.data.customized, false);
    assert.equal(images.size, 0);
    const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDNooorlPhT/9k=", "base64");
    const webp = Buffer.from("UklGRjgAAABXRUJQVlA4ICwAAABwAQCdASoCAAIAAUAmJaACdAFAAAD+6mX8GyRTcj/7Gb//p3f/9O7+0QAAAA==", "base64");
    assert.equal((await upload(adminA, "brand.jpg", jpeg, "image/jpeg")).status, 201);
    assert.equal((await upload(adminA, "brand.webp", webp, "image/webp")).status, 201);
    assert.equal((await request("getOrganizationLogo", doctorA)).contentType, "image/webp");
    assert.equal((await request("resetOrganizationTheme", adminA, "PUT")).status, 200);
    assert.equal(images.size, 0);
    assert.equal((await request("getOrganizationTheme", adminB)).payload.data.theme.brandName, "Brand B");
    assert.deepEqual(organizations.get(orgA).enabledModules, ["doctors"]);
  });

  await t.test("inactive organization and cancelled appointment lose theme access", async () => {
    const originalStatus = organizations.get(orgA).status;
    organizations.get(orgA).status = "inactive";
    assert.equal((await request("updateOrganizationTheme", adminA, "PUT", { brandName: "Inactive" })).status, 403);
    assert.equal((await request("getOrganizationTheme", doctorA)).status, 403);
    organizations.get(orgA).status = originalStatus;
    appointments[0].status = "cancelled";
    assert.equal((await request("getOrganizationTheme?appointmentId=" + appointmentA, patient)).status, 403);
  });
});
