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
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const Franchise = require("../src/models/Franchise");
const Organization = require("../src/models/Organization");
const User = require("../src/models/User");
const SubscriptionPlan = require("../src/models/SubscriptionPlan");
const ClientSubscription = require("../src/models/ClientSubscription");

test("franchise reviews, transactional onboarding and tenant isolation", {
  skip: !process.env.AROGYAVEDA_VIDEO_TEST_MONGOD,
  timeout: 140000,
}, async (t) => {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const temp = path.resolve(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temp, "arogyaveda-franchise-test-"));
  assert.match(path.relative(temp, directory), /^arogyaveda-franchise-test-[a-z0-9]{6}$/i);
  const address = "127.0.0.1:" + port;
  const url = "mongodb://" + address + "/franchise_test";
  const mongo = spawn(process.env.AROGYAVEDA_VIDEO_TEST_MONGOD, [
    "--dbpath", directory, "--bind_ip", "127.0.0.1", "--port", String(port),
    "--replSet", "franchiseTest",
  ], { windowsHide: true });
  const closed = new Promise((resolve) => mongo.once("close", resolve));
  let server;
  let io;
  let direct;
  t.after(async () => {
    if (io) await io.close();
    else if (server) await new Promise((resolve) => server.close(resolve));
    if (direct) await direct.close();
    await mongoose.disconnect();
    mongo.kill();
    await closed;
    if (path.dirname(directory) === temp) await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("Isolated MongoDB startup timed out")), 40000);
    mongo.once("error", (error) => { clearTimeout(timeout); reject(error); });
    mongo.once("close", (code) => { clearTimeout(timeout); reject(Error("Isolated MongoDB exited " + code)); });
    mongo.stdout.on("data", (buffer) => {
      if (buffer.toString().includes("Waiting for connections")) { clearTimeout(timeout); resolve(); }
    });
  });
  direct = await mongoose.mongo.MongoClient.connect(url, { directConnection: true });
  await direct.db("admin").command({ replSetInitiate: { _id: "franchiseTest", members: [{ _id: 0, host: address }] } });
  await mongoose.connect(url + "?replicaSet=franchiseTest", { serverSelectionTimeoutMS: 18000 });
  await Promise.all([Franchise, Organization, User, SubscriptionPlan, ClientSubscription].map((model) => model.init()));
  process.env.JWT_SECRET = randomBytes(32).toString("hex");

  const platform = await User.create({ name: "Platform", email: "platform@example.test", role: "super_admin", password: "fixture-password" });
  const legacy = await User.create({ name: "Legacy", email: "legacy@example.test", role: "admin", password: "fixture-password" });
  const plan = await SubscriptionPlan.create({ name: "Standard", code: "STANDARD", basePrice: 100, modules: ["doctors"] });
  const app = express();
  app.use(express.json());
  app.use("/franchises", require("../src/routes/franchiseRoute"));
  app.use("/platform", require("../src/routes/platformRoute"));
  app.use("/organization", require("../src/routes/organizationRoute"));
  app.use("/auth", require("../src/routes/authRoute"));
  io = new (require("socket.io").Server)();
  app.use((req, res, next) => { req.io = io; next(); });
  app.use("/prescriptions", require("../src/routes/prescriptionRoute"));
  app.use((error, req, res, next) => res.status(500).json({ message: error.name }));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  io.attach(server);
  io.use((socket, next) => {
    try { socket.userId = jwt.verify(socket.handshake.auth.token, process.env.JWT_SECRET).id; next(); }
    catch (error) { next(error); }
  });
  io.on("connection", (socket) => socket.join(socket.userId));
  const root = "http://127.0.0.1:" + server.address().port;
  const sign = (user) => jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET);
  async function request(route, { method = "GET", body, actor, token } = {}) {
    const response = await fetch(root + route, { method, headers: { "Content-Type": "application/json",
      ...(actor || token ? { Authorization: "Bearer " + (token || sign(actor)) } : {}),
    }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  const review = (id, status, extra = {}) => request("/franchises/" + id, {
    actor: platform, method: "PATCH", body: { status, ...extra },
  });
  const input = (slug) => ({ name: "Franchise " + slug, slug, organizationType: "franchise",
    ownerName: "Test Owner", ownerEmail: slug + "@example.test", ownerPassword: "fixture-password",
    enabledModules: ["patients", "doctors", "chat"], planId: String(plan._id), customPrice: 75,
  });
  const onboard = (id, slug, extra = {}) => request("/platform/createOrganization?franchiseId=" + id, {
    actor: platform, method: "POST", body: { ...input(slug), ...extra },
  });
  const submit = (name, email = "applicant@example.test") => request("/franchises", {
    method: "POST", body: { name, email, status: "approved", organizationId: platform._id, city: "Pune", contactName: "Test Applicant" },
  });

  await Franchise.create({ name: "Legacy example", email: "archive@example.test", status: "inactive" });
  assert.equal((await submit("Invalid", "not-email")).status, 400);
  assert.equal((await request("/franchises", { method: "POST", body: { name: {}, email: "field@example.test" } })).status, 400);
  const first = await submit("Applicant [One]");
  assert.equal(first.status, 201);
  const id = first.body.data._id;
  assert.equal(first.body.data.status, "lead");
  assert.equal(first.body.data.organizationId, null);
  assert.equal(await Organization.countDocuments(), 0);
  assert.equal(await ClientSubscription.countDocuments(), 0);
  assert.equal((await request("/franchises", { actor: legacy })).status, 403);
  assert.equal((await request("/franchises")).status, 401);
  assert.equal((await request("/franchises/" + id, { actor: legacy, method: "PATCH", body: { status: "approved" } })).status, 403);
  assert.equal((await request("/franchises?status=inactive", { actor: platform })).body.data[0].name, "Legacy example");
  const filtered = await request("/franchises?status=pending&search=%5BOne%5D&limit=1", { actor: platform });
  assert.equal(filtered.body.data[0]._id, id);
  assert.equal(filtered.body.pagination.total, 1);

  assert.equal((await onboard(id, "test-franchise")).status, 409);
  assert.equal((await review(id, "active")).status, 400);
  assert.equal((await review(id, "approved")).status, 200);
  assert.equal((await review(id, "rejected")).status, 409);
  assert.equal((await onboard(id, "test-franchise", { organizationType: "clinic" })).status, 400);
  const results = await Promise.all([onboard(id, "test-franchise"), onboard(id, "other-franchise")]);
  const result = results.find((entry) => entry.status === 201);
  assert.ok(result, JSON.stringify(results));
  assert.ok(results.every((entry) => [200, 201, 409].includes(entry.status)));
  const orgId = result.body.data.organization._id;
  assert.equal(result.body.data.franchise.organizationId, orgId);
  assert.equal(result.body.data.franchise.status, "active");
  assert.equal(result.body.data.owner.role, "clinic_admin");
  assert.equal(result.body.data.owner.password, undefined);
  assert.equal(result.body.data.organization.organizationType, "franchise");
  assert.equal(await Organization.countDocuments(), 1);
  assert.equal(await ClientSubscription.countDocuments(), 1);
  assert.equal((await onboard(id, "repeat-franchise")).status, 200);
  const details = await request("/franchises/getFranchiseById?id=" + id, { actor: platform });
  assert.equal(details.body.data.organizationId._id, orgId);
  assert.equal((await request("/franchises?status=onboarded", { actor: platform })).body.data.length, 1);

  const login = await request("/auth/login", { method: "POST", body: {
    email: result.body.data.owner.email, password: "fixture-password",
  } });
  assert.equal(login.status, 200);
  const token = login.body.token;
  assert.equal(String(login.body.user.organizationId), orgId);
  assert.equal((await request("/organization/getOverview", { token })).body.data.organization._id, orgId);
  assert.equal((await request("/organization/getSubscription", { token })).body.data[0].customPrice, 75);
  assert.equal((await request("/organization/getStaff", { token })).status, 403);
  assert.equal((await request("/organization/getOrganizationTheme", { token })).status, 200);
  assert.equal((await request("/platform/getAllOrganizations", { token })).status, 403);
  assert.equal((await request("/franchises/getFranchiseById?id=" + id, { token })).status, 403);
  assert.equal((await request("/franchises/" + id, { method: "PATCH", token, body: { status: "rejected" } })).status, 403);

  const reject = (await submit("Declined enquiry")).body.data._id;
  assert.equal((await review(reject, "rejected", { rejectionReason: "Outside service area" })).status, 200);
  assert.equal((await request("/franchises?status=rejected", { actor: platform })).body.data[0].rejectionReason, "Outside service area");
  assert.equal((await onboard(reject, "rejected-enquiry")).status, 409);

  const failureId = (await submit("Retryable enquiry")).body.data._id;
  await review(failureId, "approved");
  const create = ClientSubscription.create.bind(ClientSubscription);
  const mock = t.mock.method(ClientSubscription, "create", async () => { throw Error("Simulated subscription write failure"); });
  assert.equal((await onboard(failureId, "rollback-franchise")).status, 500);
  assert.equal(await Organization.countDocuments({ slug: "rollback-franchise" }), 0);
  assert.equal(await User.countDocuments({ email: "rollback-franchise@example.test" }), 0);
  assert.equal((await Franchise.findById(failureId)).status, "approved");
  mock.mock.restore();
  assert.equal(typeof create, "function");
  const other = await onboard(failureId, "rollback-franchise", { planId: undefined, customPrice: undefined });
  assert.equal(other.status, 201);
  const secondOwner = await User.findById(other.body.data.owner.id);
  assert.deepEqual((await request("/organization/getSubscription?organizationId=" + orgId, { actor: secondOwner })).body.data, []);
  assert.equal((await request("/organization/getOverview?organizationId=" + orgId, { actor: secondOwner })).body.data.organization._id,
    other.body.data.organization._id);

  await t.test("prescription templates and issued clinical documents remain tenant scoped and immutable", { timeout: 80000 }, async () => {
    const Appointment = require("../src/models/Appointment");
    const Prescription = require("../src/models/Prescription");
    await Prescription.init();
    const owner = await User.findById(result.body.data.owner.id);
    const org = await Organization.findById(orgId);
    await Organization.updateOne({ _id: org._id }, { $addToSet: { enabledModules: "prescriptions" } });
    const [clinician, patient, stranger] = await User.create([
      { name: "Fixture clinician", email: "rx-doctor@example.test", role: "doctor", organizationId: org._id,
        qualification: "Fixture qualification", specialty: "Fixture specialty", password: "fixture-password" },
      { name: "Fixture patient", email: "rx-patient@example.test", role: "patient", password: "fixture-password" },
      { name: "Fixture stranger", email: "rx-stranger@example.test", role: "patient", password: "fixture-password" },
    ]);
    const [visit, pending] = await Appointment.create(["confirmed", "pending"].map((status) => ({
      doctor: clinician._id, patient: patient._id, organizationId: org._id, date: new Date(), time: "10:00",
      type: "online", status,
    })));
    const rx = (url, actor, method = "GET", body) => request("/prescriptions" + url, { actor, method, body });
    assert.equal((await rx("/template", platform)).status, 403);
    assert.equal((await rx("/template", secondOwner)).status, 403);
    const initial = (await rx("/template", owner)).body.data;
    assert.equal(initial.version, 0);
    const template = await rx("/template", owner, "PUT", { version: 0, settings: { name: "Original clinic", paper: "A5", layout: "modern" } });
    assert.equal(template.status, 200, JSON.stringify(template.body));
    assert.equal((await rx("/template", owner, "PUT", { version: 0, settings: {} })).status, 409);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGMUWhDFwMDAxMDAwMDAAAAMcgEQA4dfrwAAAABJRU5ErkJggg==", "base64");
    const upload = await fetch(root + "/prescriptions/template/logo?fileName=fixture.png&version=1", {
      method: "POST", headers: { Authorization: "Bearer " + sign(owner), "Content-Type": "image/png" }, body: png,
    });
    assert.equal(upload.status, 200);
    assert.equal((await rx("/template", owner, "PUT", {
      version: 2, settings: { name: "Original clinic", logoSource: "custom", paper: "A5", layout: "modern" },
    })).status, 200);
    assert.equal((await rx("/", clinician, "POST", { appointmentId: String(pending._id) })).status, 404);
    assert.equal((await rx("/", stranger, "POST", { appointmentId: String(visit._id) })).status, 403);
    assert.equal((await rx("/", clinician, "POST", { appointmentId: String(visit._id) })).status, 409);
    const call = await require("../src/models/VideoCall").create({
      appointmentId: visit._id, organizationId: org._id, callerId: clinician._id, receiverId: patient._id,
      participants: [clinician._id, patient._id], channelName: "fixture-consultation", callType: "appointment",
      status: "accepted", acceptedAt: new Date(), eligibleUntil: new Date(Date.now() + 600000),
      expiresAt: new Date(Date.now() + 600000),
    });
    const client = require("../../frontend/node_modules/socket.io-client").io;
    const sockets = [patient, stranger, clinician].map(actor => client(root, { auth: { token: sign(actor) }, transports: ["websocket"] }));
    t.after(() => sockets.forEach(socket => socket.disconnect()));
    const events = sockets.map(() => []);
    sockets.forEach((socket, index) => socket.on("prescription:issued", payload => events[index].push(payload)));
    await Promise.all(sockets.map(socket => once(socket, "connect")));
    const draft = await rx("/", clinician, "POST", { appointmentId: String(visit._id) });
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    const id = draft.body.data._id;
    const persisted = await Prescription.findById(id).lean();
    for (const [field, expected] of Object.entries({ patientId: patient._id, doctorId: clinician._id, organizationId: org._id, appointmentId: visit._id, consultationId: call._id })) {
      assert.equal(String(persisted[field]), String(expected));
    }
    assert.equal(persisted.status, "draft");
    assert.deepEqual((await rx("/", patient)).body.data.rows, []);
    assert.deepEqual((await rx("/", stranger)).body.data.rows, []);
    assert.equal((await rx("/detail?id=" + id, patient)).status, 404);
    assert.equal((await rx("/detail?id=" + id, owner)).status, 403);
    const outsider = await User.create({ name: "Other clinician", role: "doctor", organizationId: secondOwner.organizationId,
      email: "rx-other@example.test", password: "fixture-password" });
    assert.equal((await rx("/detail?id=" + id, outsider)).status, 404);
    assert.equal((await rx("/finalize?id=" + id, outsider, "PUT", { revision: 0, confirmed: true })).status, 404);
    assert.equal((await rx("/finalize?id=" + id, clinician, "PUT", { revision: 0, confirmed: true })).status, 409);
    assert.equal((await rx("/professional", clinician, "PUT", { registration: "FIXTURE-ID", authority: "Fixture authority" })).status, 200);
    const denied = await rx("/finalize?id=" + id, clinician, "PUT", { revision: 0, confirmed: true });
    assert.equal(denied.status, 409);
    assert.match(denied.body.message, /verify your registration/);
    const professional = (await rx("/professional", owner)).body.data[0];
    assert.equal((await rx("/professional/verify?id=" + professional._id, owner, "PUT", {
      registration: professional.registration, authority: professional.authority, confirmed: true,
    })).status, 200);
    const incomplete = await rx("/draft?id=" + id, clinician, "PUT", { revision: 0,
      clinical: { medicines: [{ name: "Fixture A" }, { name: "Fixture B" }] } });
    assert.equal(incomplete.status, 200);
    const blocked = await rx("/finalize?id=" + id, clinician, "PUT", { revision: 1, confirmed: true });
    assert.equal(blocked.status, 400);
    assert.match(blocked.body.message, /rows: 1, 2/);
    assert.deepEqual((await rx("/", patient)).body.data.rows, []);
    const saved = await rx("/draft?id=" + id, clinician, "PUT", { revision: 1,
      clinical: { observations: "<Fixture text>", language: "hi", followUpDate: "2030-01-01",
        medicines: [{}, { name: "   " }, { name: "Fixture", dose: "A", frequency: "B", duration: "C" }] } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((await rx("/draft?id=" + id, clinician, "PUT", { revision: 0, clinical: {} })).status, 409);
    assert.equal(saved.body.data.clinical.medicines.length, 1);
    const preview = await rx("/preview?id=" + id, clinician);
    assert.match(preview.body.data, /DRAFT/);
    assert.match(preview.body.data, /&lt;Fixture text&gt;/);
    const issue = () => rx("/finalize?id=" + id, clinician, "PUT", { revision: 2, confirmed: true });
    const chromiumPath = process.env.PRESCRIPTION_CHROMIUM_PATH;
    process.env.PRESCRIPTION_CHROMIUM_PATH = "fixture-unavailable-chromium";
    try {
      assert.equal((await issue()).status, 500);
      assert.equal((await rx("/detail?id=" + id, clinician)).body.data.status, "draft");
    } finally {
      if (chromiumPath === undefined) delete process.env.PRESCRIPTION_CHROMIUM_PATH;
      else process.env.PRESCRIPTION_CHROMIUM_PATH = chromiumPath;
    }
    const [issued, repeated, notification] = await Promise.all([issue(), issue(), once(sockets[0], "prescription:issued")]);
    assert.deepEqual(notification[0], { id });
    assert.equal((await Prescription.findById(id)).status, "issued");
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    assert.equal(repeated.body.data.prescriptionNumber, issued.body.data.prescriptionNumber);
    assert.equal(issued.body.data.snapshot.settings.name, "Original clinic");
    assert.equal((await issue()).body.data.prescriptionNumber, issued.body.data.prescriptionNumber);
    const tokenFor = (user) => "Bearer " + sign(user);
    const getPdf = (user) => fetch(root + "/prescriptions/document?id=" + id, { headers: { Authorization: tokenFor(user) } });
    assert.equal((await getPdf(stranger)).status, 404);
    const originalResponse = await getPdf(patient);
    assert.equal(originalResponse.status, 200);
    const original = Buffer.from(await originalResponse.arrayBuffer());
    assert.equal(original.subarray(0, 4).toString(), "%PDF");
    assert.equal((await rx("/template", owner, "PUT", { version: 3, settings: { name: "Changed clinic" } })).status, 200);
    assert.deepEqual(Buffer.from(await (await getPdf(patient)).arrayBuffer()), original);
    const originalLogo = await fetch(root + "/prescriptions/branding?id=" + id, { headers: { Authorization: tokenFor(patient) } });
    assert.deepEqual(Buffer.from(await originalLogo.arrayBuffer()), png);
    assert.equal((await fetch(root + "/prescriptions/branding?id=" + id,
      { headers: { Authorization: tokenFor(stranger) } })).status, 404);
    const patientList = await rx("/", patient);
    assert.equal(patientList.status, 200, JSON.stringify(patientList.body));
    assert.deepEqual(patientList.body.data.rows.map((row) => row._id), [id]);
    assert.equal((await rx("/detail?id=" + id, clinician)).status, 200);
    const revised = await rx("/", clinician, "POST", { appointmentId: String(visit._id), previousPrescriptionId: id });
    assert.equal(revised.status, 201, JSON.stringify(revised.body));
    const replacement = revised.body.data._id;
    assert.equal((await rx("/detail?id=" + replacement, patient)).status, 404);
    assert.deepEqual((await rx("/", patient)).body.data.rows.map((row) => row._id), [id]);
    assert.equal((await rx("/draft?id=" + replacement, stranger, "PUT", { revision: 0, clinical: {} })).status, 403);
    const modified = await rx("/draft?id=" + replacement, clinician, "PUT", {
      revision: 0, clinical: { ...revised.body.data.clinical, advice: "Updated fixture instructions" },
    });
    assert.equal(modified.status, 200, JSON.stringify(modified.body));
    const [updated, editedNotice] = await Promise.all([
      rx("/finalize?id=" + replacement, clinician, "PUT", { revision: 1, confirmed: true }),
      once(sockets[0], "prescription:issued"),
    ]);
    assert.deepEqual(editedNotice[0], { id: replacement, previousId: id, edited: true });
    assert.deepEqual(events.map(list => list.length), [2, 0, 0]);
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.data.snapshot.versionNumber, 2);
    assert.equal((await rx("/detail?id=" + replacement, patient)).body.data.clinical.advice, "Updated fixture instructions");
    assert.equal(updated.body.data.snapshot.settings.name, "Original clinic");
    assert.equal(updated.body.data.snapshot.originalNumber, issued.body.data.prescriptionNumber);
    assert.deepEqual((await rx("/", patient)).body.data.rows.map((row) => row._id), [replacement]);
    const changedPdf = await fetch(root + "/prescriptions/document?id=" + replacement, { headers: { Authorization: tokenFor(patient) } });
    assert.equal(changedPdf.status, 200);
    assert.notDeepEqual(Buffer.from(await changedPdf.arrayBuffer()), original);
    assert.equal((await rx("/detail?id=" + id, patient)).body.data.status, "superseded");
    assert.equal((await rx("/revoke?id=" + replacement, clinician, "PUT", { confirmed: true, reason: "Fixture correction" })).status, 200);
    assert.equal((await rx("/detail?id=" + replacement, patient)).body.data.status, "revoked");
    const history = await rx("/", patient);
    assert.equal(history.body.data.rows.length, 1);
    assert.equal((await rx("/?status=superseded", patient)).body.data.rows[0]._id, id);
    assert.equal((await rx("/detail?id=" + replacement, patient)).body.data.versions[1].status, "superseded");
    assert.ok(history.body.data.rows.every((item) => item.followUpDate === "2030-01-01"));
    assert.equal(history.body.data.filters.doctors[0]._id, String(clinician._id));
    await Organization.updateOne({ _id: org._id }, { $pull: { enabledModules: "prescriptions" } });
    assert.equal((await rx("/", clinician, "POST", { appointmentId: String(visit._id) })).status, 403);
    assert.equal((await rx("/detail?id=" + id, patient)).status, 200);
    assert.equal((await getPdf(clinician)).status, 200);
  });

  await t.test("platform analytics aggregate real records, validate dates, and require Super Admin", async () => {
    const { resolveRange } = require("../src/controllers/platformAnalyticsController");
    const now = Date.parse("2024-03-15T06:30:00.000Z");
    const todayRange = resolveRange({ range: "today" }, now);
    assert.equal(todayRange.comparisonStart, Date.parse("2024-03-13T18:30:00.000Z"));
    assert.equal(todayRange.comparisonEnd, Date.parse("2024-03-14T06:30:00.000Z"));
    const monthRange = resolveRange({ range: "thisMonth" }, now);
    assert.equal(monthRange.comparisonStart, Date.parse("2024-01-31T18:30:00.000Z"));
    assert.equal(monthRange.comparisonEnd, Date.parse("2024-02-15T06:30:00.000Z"));
    const analytics = "/platform/getPlatformAnalytics";
    assert.equal((await request(analytics)).status, 401);
    assert.equal((await request(analytics, { actor: legacy })).status, 403);
    assert.equal((await request(analytics, { token })).status, 403);
    const get = (query = "") => request(analytics + query, { actor: platform });
    assert.equal((await get("?range=invalid")).status, 400);
    assert.equal((await get("?range=custom&start=2020-02-30&end=2020-03-03")).status, 400);
    assert.equal((await get("?range=custom&start=2020-03-04&end=2020-03-03")).status, 400);
    const range = "?range=custom&start=2020-03-02&end=2020-03-04";
    const empty = await get(range);
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.equal(empty.body.data.periods.organizations.selected, 0);
    assert.ok(empty.body.data.trend.every((row) => row.organizations === 0 && row.subscriptions === 0));
    assert.deepEqual(empty.body.data.activity, []);
    const begins = new Date("2020-03-01T18:30:00.000Z");
    const before = new Date(begins.getTime() - 1);
    const [organization] = await Organization.create([{
      name: "Analytics Clinic", slug: "analytics-fixture", organizationType: "clinic",
      ownerName: "Fixture", ownerEmail: "analytics@example.test", status: "inactive", createdAt: begins,
    }]);
    const [annual, foreign, unused] = await SubscriptionPlan.create([
      { name: "Annual fixture", code: "ANNUAL", billingCycle: "yearly", basePrice: 1200, currency: "INR" },
      { name: "Foreign fixture", code: "FOREIGN", basePrice: 500, currency: "USD" },
      { name: "Unused fixture", code: "UNUSED", basePrice: 400 },
    ]);
    await ClientSubscription.create([
      { organizationId: organization._id, planId: annual._id, customPrice: 0, status: "active", createdAt: begins },
      { organizationId: organization._id, planId: annual._id, status: "expired", createdAt: begins },
      { organizationId: organization._id, planId: foreign._id, status: "cancelled", createdAt: begins },
      { organizationId: organization._id, planId: annual._id, customPrice: 400, status: "trial", createdAt: before },
    ]);
    await User.create({ name: "Fixture patient", email: "analytics-patient@example.test",
      password: "fixture-password", role: "patient", createdAt: begins });
    const snapshot = await get(range);
    assert.equal(snapshot.status, 200, JSON.stringify(snapshot.body));
    const result = snapshot.body.data;
    assert.deepEqual(result.trend.map((row) => row.date), ["2020-03-02", "2020-03-03", "2020-03-04"]);
    assert.equal(result.trend[0].patients, 1);
    assert.equal(result.trend[0].subscriptions, 3);
    assert.equal(result.trend[0].organizations, 1);
    assert.equal(result.trend[0].assignedValue, 1200);
    assert.equal(result.periods.subscriptions.previous, 1);
    assert.equal(result.financial.selected, 1200);
    assert.equal(result.financial.unavailable, 1);
    assert.equal(result.summary.inactiveOrganizations, 1);
    assert.equal(result.summary.expiredSubscriptions, 1);
    assert.equal(result.distributions.plans.find(({ _id }) => _id === String(unused._id)).count, 0);
    assert.equal(result.distributions.plans.find(({ _id }) => _id === String(annual._id)).value, 1600);
    assert.ok(result.activity.some((item) => item.name === "Fixture patient"));
    assert.doesNotMatch(JSON.stringify(result.activity), /email|password|fixture-password/);
    const legacyOverview = await request("/platform/getPlatformOverview", { actor: platform });
    for (const [key, value] of Object.entries(legacyOverview.body.data)) assert.equal(result.summary[key], value);
    const all = await get("?range=allTime");
    assert.equal(all.body.data.range.grain, "month");
    assert.equal(all.body.data.trend[0].date, "2020-03");
    assert.equal(all.body.data.periods.users.previous, null);
    assert.ok(all.body.data.activity.some((item) => item.kind === "franchise"));
  });
});
