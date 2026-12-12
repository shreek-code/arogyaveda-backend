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
  timeout: 65000,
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
  let direct;
  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (direct) await direct.close();
    await mongoose.disconnect();
    mongo.kill();
    await closed;
    if (path.dirname(directory) === temp) await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("Isolated MongoDB startup timed out")), 18000);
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
  app.use((error, req, res, next) => res.status(500).json({ message: error.name }));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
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
});
