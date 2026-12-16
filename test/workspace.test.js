const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const User = require("../src/models/User");
const Organization = require("../src/models/Organization");
const Appointment = require("../src/models/Appointment");
const ClientSubscription = require("../src/models/ClientSubscription");
const SubscriptionPlan = require("../src/models/SubscriptionPlan");
const ChatMessage = require("../src/models/ChatMessage");
const Order = require("../src/models/Order");
const Product = require("../src/models/Product");
const WaterIntake = require("../src/models/WaterIntake");

const id = (number) => number.toString(16).padStart(24, "0");
const orgA = id(1);
const orgB = id(2);
const clinicA = id(3);
const clinicB = id(4);
const doctorA = id(5);
const doctorB = id(6);
const staffA = id(7);
const patient = id(8);
const superAdmin = id(9);
const admin = id(10);
const appointmentA = id(11);
const appointmentB = id(12);
const legacyAppointment = id(13);
const planId = id(14);
const routes = {
  appointments: require("../src/routes/appointmentRoute"),
  auth: require("../src/routes/authRoute"),
  chat: require("../src/routes/chatRoute"),
  dashboard: require("../src/routes/dashboardRoute"),
  doctors: require("../src/routes/doctorRoute"),
  orders: require("../src/routes/orderRoute"),
  organization: require("../src/routes/organizationRoute"),
  products: require("../src/routes/productRoute"),
  wellness: require("../src/routes/wellnessRoute"),
  platform: require("../src/routes/platformRoute"),
};

function record(_id, role, organizationId, fields = {}) {
  return { _id, role, organizationId, status: "active", ...fields,
    toObject() { const { toObject, ...data } = this; return data; } };
}

function matches(row, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (value !== null && typeof value === "object") {
      if (value.$in) return value.$in.includes(row[key]);
      if (value.$nin) return !value.$nin.includes(row[key]);
    }
    return (row[key] ?? null) === value;
  });
}

function query(result) {
  return {
    select() { return this; },
    sort() { return this; },
    limit() { return this; },
    populate() { return this; },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
}

test("workspace routes enforce roles, capabilities, and tenant filters through Express", async (t) => {
  const secret = randomBytes(32).toString("hex");
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  const modules = ["doctors", "staff", "patients", "appointments"];
  const organizations = [
    { _id: orgA, name: "Clinic A", status: "active", enabledModules: [...modules] },
    { _id: orgB, name: "Clinic B", status: "active", enabledModules: [...modules] },
  ];
  const users = [
    record(clinicA, "clinic_admin", orgA), record(clinicB, "clinic_admin", orgB),
    record(doctorA, "doctor", orgA), record(doctorB, "doctor", orgB),
    record(staffA, "staff", orgA, { permissions: ["appointments.view"] }),
    record(patient, "patient", null), record(superAdmin, "super_admin", null), record(admin, "admin", null),
  ];
  const appointments = [
    { _id: appointmentA, patient, doctor: doctorA, organizationId: orgA, status: "pending" },
    { _id: appointmentB, patient, doctor: doctorB, organizationId: orgB, status: "pending" },
    { _id: legacyAppointment, patient, doctor: doctorA, status: "pending" },
  ];
  const matchUser = (filter) => users.find((user) => matches(user, filter));
  const matchAppointment = (filter) => appointments.find((appointment) => matches(appointment, filter));
  const update = (match) => (filter, changes) => {
    const row = match(filter);
    if (row) Object.assign(row, changes.$set);
    return query(row || null);
  };

  t.mock.method(User, "findById", (userId) => query(matchUser({ _id: userId })));
  t.mock.method(User, "findOne", (filter) => query(matchUser(filter)));
  t.mock.method(User, "find", (filter) => query(users.filter((user) => matches(user, filter))));
  // This suite checks HTTP integration with in-memory fixtures. The directory
  // suite separately exercises the aggregation against local MongoDB.
  t.mock.method(User, "aggregate", (pipeline) => ({
    async option() {
      const { _id, ...filter } = pipeline[0].$match;
      const doctors = users.filter((user) => matches(user, filter) &&
        (!_id || user._id === String(_id)) &&
        (!user.organizationId || organizations.some((org) => org._id === user.organizationId && org.status === "active")));
      return pipeline.at(-1).$facet ? [{ results: doctors, total: [{ value: doctors.length }] }] : doctors;
    },
  }));
  t.mock.method(User, "exists", (filter) => query(Boolean(matchUser(filter))));
  t.mock.method(User, "findOneAndUpdate", update(matchUser));
  t.mock.method(User, "countDocuments", (filter) => query(users.filter((user) => matches(user, filter)).length));
  t.mock.method(User, "create", async (input) => {
    const row = record(id(50 + users.length), input.role, input.organizationId, input);
    users.push(row);
    return row;
  });
  t.mock.method(Organization, "findById", (organizationId) => query(organizations.find((row) => row._id === organizationId)));
  t.mock.method(Appointment, "find", (filter) => query(appointments.filter((row) => matches(row, filter))));
  t.mock.method(Appointment, "findOneAndUpdate", update(matchAppointment));
  t.mock.method(Appointment, "countDocuments", (filter) => query(appointments.filter((row) => matches(row, filter)).length));
  t.mock.method(Appointment, "distinct", (key, filter) => query([...new Set(appointments.filter((row) => matches(row, filter)).map((row) => row[key]))]));
  t.mock.method(Appointment, "exists", (filter) => query(Boolean(matchAppointment(filter))));
  t.mock.method(ChatMessage, "find", () => query([]));

  const events = [];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.io = { to: (room) => ({ emit: (event) => events.push({ room, event }) }) };
    next();
  });
  for (const [path, route] of Object.entries(routes)) app.use("/api/v1/" + path, route);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  async function request(path, userId, method = "GET", body) {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/v1" + path, {
      method,
      headers: { Authorization: "Bearer " + jwt.sign({ id: userId }, secret), "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, ...(await response.json()) };
  }

  await t.test("profile identifies the trusted organization and workspace", async () => {
    const response = await request("/auth/me", clinicA);
    assert.equal(response.user.role, "clinic_admin");
    assert.equal(response.user.organization._id, orgA);
  });

  await t.test("two clinic admins see their own appointments and doctors only", async () => {
    assert.deepEqual((await request("/appointments", clinicA)).data.map((row) => row._id), [appointmentA]);
    assert.deepEqual((await request("/appointments", clinicB)).data.map((row) => row._id), [appointmentB]);
    assert.deepEqual((await request("/organization/getDoctors", clinicA)).data.map((row) => row._id), [doctorA]);
    assert.equal((await request("/appointments/" + appointmentB, clinicA, "PATCH", { status: "confirmed" })).status, 404);
    assert.equal((await request("/doctors/" + doctorB, clinicA, "PATCH", { status: "inactive" })).status, 404);
    assert.equal((await request("/doctors/" + doctorA, clinicA, "PATCH", { status: "inactive" })).status, 200);
    assert.equal((await request("/doctors/" + doctorA, clinicA, "PATCH", { status: "active" })).status, 200);
  });

  await t.test("staff permissions are module-bound and status changes are scoped", async () => {
    assert.equal((await request("/appointments", staffA)).status, 200);
    assert.equal((await request("/appointments/" + appointmentA, staffA, "PATCH", { status: "confirmed" })).status, 403);
    assert.equal((await request("/organization/getDoctors", staffA)).status, 403);
    assert.equal((await request("/wellness/water", staffA)).status, 403);
    assert.equal((await request("/organization/updateStaff?id=" + staffA, staffA, "PATCH", { permissions: ["appointments.manage"] })).status, 403);
    assert.equal((await request("/organization/updateStaff?id=" + staffA, clinicA, "PATCH", { permissions: ["platform.admin"] })).status, 400);
    assert.equal((await request("/organization/updateStaff?id=" + staffA, clinicB, "PATCH", { status: "inactive" })).status, 404);
    assert.equal((await request("/organization/updateStaff?id=" + staffA, clinicA, "PATCH", { permissions: ["appointments.manage"] })).status, 200);
    assert.equal((await request("/appointments/" + appointmentA, staffA, "PATCH", { status: "confirmed" })).status, 200);
    organizations[0].enabledModules = modules.filter((module) => module !== "appointments");
    assert.equal((await request("/appointments", staffA)).status, 403);
    organizations[0].enabledModules = [...modules];
    organizations[0].status = "inactive";
    assert.equal((await request("/organization/getDoctors", clinicA)).status, 403);
    organizations[0].status = "active";
    assert.equal((await request("/organization/updateStaff?id=" + staffA, clinicA, "PATCH", { status: "inactive" })).status, 200);
    assert.equal((await request("/appointments", staffA)).status, 401);
    assert.equal((await request("/organization/updateStaff?id=" + staffA, clinicA, "PATCH", { status: "active" })).status, 200);
  });

  await t.test("staff and doctor creation derive organization and role and omit passwords", async () => {
    const password = randomBytes(12).toString("hex");
    const staff = await request("/organization/createStaff", clinicA, "POST", {
      name: "Test Staff", email: "staff@example.test", password, role: "super_admin", organizationId: orgB,
    });
    assert.equal(staff.status, 201);
    assert.equal(staff.data.role, "staff");
    assert.equal(staff.data.organizationId, orgA);
    assert.equal(staff.data.password, undefined);
    assert.ok(await bcrypt.compare(password, matchUser({ _id: staff.data._id }).password));
    const doctor = await request("/doctors", clinicA, "POST", {
      name: "Test Doctor", email: "doctor@example.test", password, specialty: "Ayurveda",
      qualification: "Medical qualification", organizationId: orgB, role: "clinic_admin",
    });
    assert.equal(doctor.status, 201);
    assert.equal(doctor.data.role, "doctor");
    assert.equal(doctor.data.organizationId, orgA);
    assert.equal(doctor.data.password, undefined);
  });

  await t.test("participant ownership, chat restrictions, and legacy records remain separate", async () => {
    assert.deepEqual((await request("/appointments", doctorA)).data.map((row) => row._id), [appointmentA, legacyAppointment]);
    assert.equal((await request("/appointments", patient)).data.length, 3);
    assert.equal((await request("/chat/messages?withUser=" + doctorA, patient)).status, 200);
    assert.equal((await request("/chat/messages?withUser=" + doctorA, clinicA)).status, 403);
    assert.equal((await request("/chat/messages?withUser=" + patient, superAdmin)).status, 403);
    for (const role of [doctorA, clinicA, staffA, superAdmin]) assert.equal((await request("/orders", role)).status, 403);
    assert.equal((await request("/platform/getOrganizationDetails?id=" + orgA, clinicA)).status, 403);
    assert.equal((await request("/organization/getDoctors", patient)).status, 403);
    assert.equal((await request("/dashboard/users/" + superAdmin, admin, "PATCH", { status: "inactive" })).status, 404);
    assert.equal((await request("/dashboard/users/" + clinicA, admin, "PATCH", { status: "inactive" })).status, 404);
  });

  await t.test("patient registration, login, booking, chat, pharmacy, ordering, and wellness retain their HTTP contracts", async (subtest) => {
    const items = [];
    const logs = [];
    const product = { _id: id(100), name: "Test product", price: 225, stock: 10, status: "active", async save() {} };
    subtest.mock.method(Appointment, "create", async (data) => {
      const row = { ...data, _id: id(101), status: "pending", async populate() {} };
      appointments.push(row);
      return row;
    });
    subtest.mock.method(ChatMessage, "create", async (data) => ({ ...data, _id: id(102), async populate() {} }));
    subtest.mock.method(Product, "find", () => query([product]));
    subtest.mock.method(Product, "findOne", (filter) => query(matches(product, filter) ? product : null));
    subtest.mock.method(Order, "create", async (data) => {
      const row = { ...data, _id: id(103) };
      items.push(row);
      return row;
    });
    subtest.mock.method(Order, "find", (filter) => query(items.filter((row) => matches(row, filter))));
    subtest.mock.method(WaterIntake, "create", async (data) => { logs.push(data); return data; });
    subtest.mock.method(WaterIntake, "find", (filter) => query(logs.filter((row) => row.user === filter.user)));
    const password = randomBytes(12).toString("hex");
    const registered = await request("/auth/register", patient, "POST", {
      name: "Marketplace patient", email: "patient@example.test", password, role: "clinic_admin", organizationId: orgA,
    });
    assert.equal(registered.status, 201);
    assert.equal(registered.user.role, "patient");
    assert.equal(registered.user.organizationId, undefined);
    assert.equal((await request("/auth/login", patient, "POST", { email: registered.user.email, password })).status, 200);
    const member = registered.user._id;
    assert.equal((await request("/doctors", member)).status, 200);
    assert.equal((await request("/doctors/" + doctorA, member)).status, 200);
    const booking = await request("/appointments", member, "POST", { doctorId: doctorA, date: "2030-01-01", time: "10:00 AM" });
    assert.equal(booking.status, 201);
    assert.equal(booking.data.organizationId, orgA);
    assert.equal((await request("/chat/messages", member, "POST", { recipient: doctorA, text: "Hello" })).status, 201);
    assert.ok(events.some((entry) => entry.room === doctorA && entry.event === "chat:message"));
    assert.equal((await request("/products", member)).status, 200);
    const order = await request("/orders", member, "POST", {
      items: [{ productId: product._id, quantity: 2 }],
      address: { name: "Recipient", phone: "0000000000", line1: "Test address", city: "Test city", pincode: "000000" },
    });
    assert.equal(order.status, 201);
    assert.equal(order.data.subtotal, 450);
    assert.equal((await request("/orders", member)).data.length, 1);
    assert.equal((await request("/orders", patient)).data.length, 0);
    assert.equal((await request("/wellness/water", member, "POST", { amountMl: 250 })).status, 201);
    assert.equal((await request("/wellness/water", member)).totalMl, 250);
  });

  await t.test("onboarding creates a linked owner and transaction failures leave no partial data", async (subtest) => {
    const session = {};
    let failOwner = false;
    subtest.mock.method(mongoose.connection, "transaction", async (operation) => {
      const organizationCount = organizations.length;
      const userCount = users.length;
      try { return await operation(session); } catch (error) {
        organizations.splice(organizationCount);
        users.splice(userCount);
        throw error;
      }
    });
    subtest.mock.method(Organization, "findOne", () => query(null));
    subtest.mock.method(Organization, "create", async ([data], options) => {
      assert.equal(options.session, session);
      const row = { ...data, _id: id(80 + organizations.length) };
      organizations.push(row);
      return [row];
    });
    subtest.mock.method(User, "create", async ([data], options) => {
      assert.equal(options.session, session);
      if (failOwner) throw Error("Simulated write failure");
      const row = record(id(50 + users.length), data.role, data.organizationId, data);
      users.push(row);
      return [row];
    });
    subtest.mock.method(SubscriptionPlan, "findById", () => query({ _id: planId, modules }));
    subtest.mock.method(ClientSubscription, "create", async (data) => data);
    const input = { name: "Onboarded clinic", slug: "onboarded", ownerName: "Clinic owner", ownerEmail: "owner@example.test",
      ownerPassword: randomBytes(12).toString("hex"), organizationType: "clinic", enabledModules: modules };
    const response = await request("/platform/createOrganization", superAdmin, "POST", input);
    assert.equal(response.status, 201);
    assert.equal(response.data.owner.role, "clinic_admin");
    assert.equal(response.data.owner.password, undefined);
    const persistedOwner = matchUser({ _id: response.data.owner.id });
    assert.equal(persistedOwner.organizationId, response.data.organization._id);
    assert.equal((await request("/platform/assignClientSubscription", superAdmin, "POST", {
      organizationId: persistedOwner.organizationId, planId, status: "active",
    })).status, 201);
    failOwner = true;
    assert.equal((await request("/platform/createOrganization", superAdmin, "POST", {
      ...input, slug: "failed", ownerEmail: "failed@example.test",
    })).status, 500);
    assert.equal(organizations.some((row) => row.slug === "failed"), false);
  });
});
