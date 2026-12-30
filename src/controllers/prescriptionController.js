const { randomUUID } = require("node:crypto");
const mongoose = require("mongoose");
const Appointment = require("../models/Appointment");
const Organization = require("../models/Organization");
const OrganizationThemeImage = require("../models/OrganizationThemeImage");
const User = require("../models/User");
const VideoCall = require("../models/VideoCall");
const Prescription = require("../models/Prescription");
const Template = require("../models/PrescriptionTemplate");
const Professional = require("../models/PrescriptionProfessional");
const Audit = require("../models/PrescriptionAudit");
const { validThemeImage } = require("../utils/themeImage");
const { canUseModule } = require("../middleware/organizationAccess");
const { safeText, templateSettings, clinicalInput, problem, documentHtml, renderPrescription } = require("../utils/prescriptionDocument");

const moduleKey = "prescriptions";
const validId = (value) => typeof value === "string" && mongoose.isObjectIdOrHexString(value);
const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });
const missing = () => problem("Prescription record not found.", 404);
const conflict = () => problem("Prescription changed. Reload before retrying.", 409);
const imageUri = (data, type) => data && type ? "data:" + type + ";base64," + data.toString("base64") : undefined;

function handler(action) {
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      await action(req, res);
    } catch (error) {
      const status = error.prescriptionStatus || (error.code === 11000 ? 409 : 500);
      const message = error.prescriptionStatus ? error.message :
        status === 409 ? conflict().message : "Unable to complete the prescription request.";
      res.status(status).json({ success: false, message });
    }
  };
}

function audit(req, organizationId, recordId, action, session) {
  return Audit.create([{ actorId: req.user._id, organizationId, recordId, action }], session ? { session } : {});
}

async function organization(req) {
  if (!req.user.organizationId) throw problem("Prescription access is unavailable.", 403);
  const org = await Organization.findById(req.user.organizationId).select("+themeSettings name address city phone enabledModules status");
  if (!canUseModule(org, moduleKey)) throw problem("Prescription access is unavailable.", 403);
  return org;
}

async function encounter(req, appointmentId, requireEvidence = true) {
  if (!validId(appointmentId)) throw missing();
  const org = await organization(req);
  const visit = await Appointment.findOne({
    _id: appointmentId, doctor: req.user._id, organizationId: org._id, status: { $in: ["confirmed", "completed"] },
  }).select("doctor patient organizationId type status date");
  if (!visit) throw missing();
  let consultationId;
  if (requireEvidence && visit.status !== "completed") {
    const now = new Date();
    const call = visit.type === "online" && await VideoCall.findOne({
      appointmentId: visit._id, participants: { $all: [visit.doctor, visit.patient] },
      organizationId: org._id, acceptedAt: { $type: "date" },
      $or: [{ status: "accepted", active: true, expiresAt: { $gt: now } }, { status: "ended" }],
    }).sort({ active: -1, acceptedAt: -1 }).select("_id");
    if (!call) throw problem("A completed encounter or an accepted video consultation is required.", 409);
    consultationId = call._id;
  }
  const patient = await User.findOne({ _id: visit.patient, role: "patient" }).select("name");
  if (!patient) throw missing();
  return { org, visit, patient, consultationId };
}

function defaultSettings(org) {
  return templateSettings({ name: org.name, address: org.address || "", city: org.city || "", phone: org.phone || "" });
}

async function templateFor(org, includeLogo = false) {
  const template = await Template.findOne({ organizationId: org._id }).select(includeLogo ? "+logo +logoType" : "-updatedBy");
  return { row: template, settings: template?.settings || defaultSettings(org), version: template?.version || 0 };
}

async function resolveLogo(org, settings, template) {
  if (settings.logoSource === "custom") return imageUri(template?.logo, template?.logoType);
  if (settings.logoSource !== "organization" || !org.themeSettings?.logo) return undefined;
  const file = await OrganizationThemeImage.findOne({ _id: org.themeSettings.logo, organizationId: org._id });
  return imageUri(file?.content, file?.contentType);
}

function entitled(req, extra = {}) {
  if (req.user.role === "doctor") return { doctorId: req.user._id,
    $and: [{ $or: [
      { status: { $in: ["issued", "revoked"] } },
      { status: "draft", organizationId: req.user.organizationId || null },
    ] }], ...extra };
  return { patientId: req.user._id, status: { $in: ["issued", "revoked"] }, ...extra };
}

async function record(req, extra = {}, pdf = false) {
  if (!validId(req.query.id)) throw missing();
  const row = await Prescription.findOne(entitled(req, { _id: req.query.id, ...extra })).select(pdf ? "+pdf" : "-__v");
  if (!row) throw missing();
  return row;
}

async function presentation(row) {
  const data = row.toObject();
  delete data.pdf;
  delete data.logo;
  delete data.logoType;
  delete data.lineageKey;
  delete data.__v;
  if (row.status === "issued" && await Prescription.exists({ previousPrescriptionId: row._id, status: { $in: ["issued", "revoked"] } })) {
    data.status = "superseded";
  }
  return data;
}

function contentType(req) {
  const type = req.get("content-type")?.split(";")[0];
  if (!validThemeImage(req.body, type, req.query.fileName)) throw problem("Choose a valid PNG, JPEG or WebP image.");
  return type;
}

const readTemplate = handler(async (req, res) => {
  const org = await organization(req);
  const { row, settings, version } = await templateFor(org, true);
  const doctors = await User.find({ organizationId: org._id, role: "doctor", status: "active" })
    .select("name qualification specialty").sort({ name: 1 }).limit(250).lean();
  const organizationLogo = await resolveLogo(org, { logoSource: "organization" }, row);
  const customLogo = imageUri(row?.logo, row?.logoType);
  ok(res, { settings, version, doctors, organizationLogo, customLogo });
});

const saveTemplate = handler(async (req, res) => {
  const org = await organization(req);
  const { settings, version, reset } = req.body;
  if (!Number.isInteger(version) || version < 0) throw conflict();
  const changes = reset === true ? defaultSettings(org) : templateSettings(settings);
  const row = await Template.findOneAndUpdate({ organizationId: org._id,
    ...(version ? { version } : { version: { $exists: false } }) },
  { $set: { settings: changes, updatedBy: req.user._id }, $inc: { version: 1 } },
  { new: true, upsert: version === 0, setDefaultsOnInsert: false });
  if (!row) throw conflict();
  await audit(req, org._id, row._id, "template.saved");
  ok(res, { settings: row.settings, version: row.version });
});

const uploadLogo = handler(async (req, res) => {
  const org = await organization(req);
  const type = contentType(req);
  const version = Number(req.query.version);
  if (!Number.isInteger(version) || version < 0) throw conflict();
  const row = await Template.findOneAndUpdate({ organizationId: org._id,
    ...(version ? { version } : { version: { $exists: false } }) },
  { $setOnInsert: { settings: defaultSettings(org) }, $set: { logo: req.body, logoType: type, updatedBy: req.user._id },
    $inc: { version: 1 } }, { new: true, upsert: version === 0, setDefaultsOnInsert: false });
  if (!row) throw conflict();
  await audit(req, org._id, row._id, "template.logo");
  ok(res, { version: row.version, hasLogo: true });
});

async function sampleContext(req) {
  const org = await organization(req);
  const { row } = await templateFor(org, true);
  const settings = templateSettings(req.body.settings);
  const doctor = validId(req.body.doctorId) ? await User.findOne({ _id: req.body.doctorId,
    organizationId: org._id, role: "doctor" }).select("name qualification specialty") : null;
  const professional = doctor && await Professional.findOne({ doctorId: doctor._id, organizationId: org._id });
  return { settings, doctor: { name: doctor?.name || "Sample clinician", qualification: doctor?.qualification,
    specialty: doctor?.specialty, registration: professional?.registration, authority: professional?.authority },
  patient: { name: "Sample patient" }, clinical: clinicalInput({ language: settings.language, medicines: [{ name: "Sample medicine" }] }),
  logo: await resolveLogo(org, settings, row), mark: "SAMPLE — NOT VALID FOR MEDICAL USE" };
}

function sendPdf(res, pdf, name) {
  res.type("pdf").set("Content-Disposition", 'inline; filename="' + name + '.pdf"').send(Buffer.from(pdf));
}

const sample = handler(async (req, res) => sendPdf(res, await renderPrescription(await sampleContext(req)), "Prescription_Sample"));

const readProfessional = handler(async (req, res) => {
  const org = await organization(req);
  const query = { organizationId: org._id, ...(req.user.role === "doctor" && { doctorId: req.user._id }) };
  const rows = await Professional.aggregate([
    { $match: query },
    { $limit: 250 },
    { $project: { doctorId: 1, registration: 1, authority: 1, verifiedAt: 1,
      hasSignature: { $eq: [{ $type: "$signature" }, "binData"] } } },
  ]);
  ok(res, rows);
});

const saveProfessional = handler(async (req, res) => {
  const org = await organization(req);
  const registration = safeText(req.body.registration, 100);
  const authority = safeText(req.body.authority, 160);
  if (!registration || !authority) throw problem("Registration number and authority are required.");
  const prior = await Professional.findOne({ doctorId: req.user._id });
  if (prior && String(prior.organizationId) === String(org._id) && prior.registration === registration && prior.authority === authority) {
    return ok(res, { registration, authority, verifiedAt: prior.verifiedAt });
  }
  const row = await Professional.findOneAndUpdate({ doctorId: req.user._id },
    { $set: { organizationId: org._id, registration, authority }, $unset: { verifiedAt: 1, verifiedBy: 1 } },
    { new: true, upsert: true });
  await audit(req, org._id, row._id, "professional.submitted");
  ok(res, { registration, authority });
});

const verifyProfessional = handler(async (req, res) => {
  const org = await organization(req);
  if (!validId(req.query.id) || req.body.confirmed !== true) throw problem("Confirm independent registration verification.");
  const row = await Professional.findOneAndUpdate({ _id: req.query.id, organizationId: org._id,
    registration: safeText(req.body.registration, 100), authority: safeText(req.body.authority, 160) },
  { $set: { verifiedAt: new Date(), verifiedBy: req.user._id } }, { new: true });
  if (!row) throw missing();
  await audit(req, org._id, row._id, "professional.verified");
  ok(res, { verifiedAt: row.verifiedAt });
});

const signature = (remove) => handler(async (req, res) => {
  const org = await organization(req);
  const update = remove ? { $unset: { signature: 1, signatureType: 1 } } :
    { $set: { signature: req.body, signatureType: contentType(req) } };
  const row = await Professional.findOneAndUpdate({ doctorId: req.user._id, organizationId: org._id }, update);
  if (!row) throw problem("Save professional registration details first.", 409);
  await audit(req, org._id, row._id, remove ? "signature.removed" : "signature.saved");
  ok(res, { hasSignature: !remove });
});

const create = handler(async (req, res) => {
  const { org, visit, patient, consultationId } = await encounter(req, req.body.appointmentId);
  const scope = { appointmentId: visit._id, organizationId: org._id, doctorId: req.user._id, patientId: patient._id };
  const history = await Prescription.findOne({ ...scope, status: { $in: ["issued", "revoked"] } })
    .sort({ issuedAt: -1, _id: -1 }).select("status");
  const prior = req.body.previousPrescriptionId;
  if (prior !== undefined && (!validId(prior) || !history || String(history._id) !== prior)) throw missing();
  if (history && !prior) throw problem("Use the revision workflow to replace an issued prescription.", 409);
  const original = prior && await Prescription.findById(prior).select("clinical");
  const clinical = original ? original.clinical : clinicalInput(req.body.clinical);
  const result = await Prescription.findOneAndUpdate({ ...scope, status: "draft" }, {
    $setOnInsert: { ...scope, patientName: patient.name, lineageKey: prior || "original", status: "draft", consultationType: visit.type, clinical,
      createdAt: new Date(), updatedAt: new Date(),
      ...(consultationId && { consultationId }),
      ...(original && { previousPrescriptionId: original._id }) },
  }, { upsert: true, new: true, includeResultMetadata: true, timestamps: false });
  const row = result.value;
  if (!result.lastErrorObject.updatedExisting) {
    await audit(req, org._id, row._id, original ? "revision.created" : "draft.created");
  }
  const data = await presentation(row);
  data.patientName = patient.name;
  ok(res, data, result.lastErrorObject.updatedExisting ? 200 : 201);
});

const update = handler(async (req, res) => {
  const row = await record(req, { status: "draft" });
  await encounter(req, String(row.appointmentId), false);
  if (!Number.isInteger(req.body.revision)) throw conflict();
  const saved = await Prescription.findOneAndUpdate({
    _id: row._id, doctorId: req.user._id, status: "draft", revision: req.body.revision,
  }, { $set: { clinical: clinicalInput(req.body.clinical) }, $inc: { revision: 1 } }, { new: true });
  if (!saved) throw conflict();
  ok(res, await presentation(saved));
});

async function draftContext(req, row, issuing) {
  const { org, visit, patient } = await encounter(req, String(row.appointmentId), issuing);
  if (String(visit.patient) !== String(row.patientId) || String(org._id) !== String(row.organizationId)) throw missing();
  const { settings, row: template, version } = await templateFor(org, true);
  const professional = await Professional.findOne({ doctorId: req.user._id, organizationId: org._id })
    .select(issuing ? "+signature +signatureType" : "registration authority verifiedAt");
  const clinician = await User.findOne({ _id: req.user._id, organizationId: org._id, role: "doctor", status: "active" })
    .select("name qualification specialty");
  if (!clinician) throw missing();
  const { name, qualification, specialty } = clinician;
  if (issuing && !professional?.verifiedAt) {
    throw problem("Your organization administrator must verify your registration before you can issue this prescription.", 409);
  }
  if (issuing && (!name || !qualification || !specialty)) {
    throw problem("Complete your name, qualification and specialty before issuance.", 409);
  }
  const prior = row.previousPrescriptionId && await Prescription.findOne({
    _id: row.previousPrescriptionId, doctorId: row.doctorId, patientId: row.patientId,
    organizationId: row.organizationId, appointmentId: row.appointmentId,
    status: { $in: ["issued", "revoked"] },
  }).select("+logo +logoType");
  if (row.previousPrescriptionId && !prior?.snapshot?.settings) throw missing();
  const doctor = { id: req.user._id, name, qualification, specialty, registration: professional?.registration,
    authority: professional?.authority, verifiedAt: professional?.verifiedAt };
  return {
    settings: prior?.snapshot.settings || settings, templateVersion: prior?.snapshot.templateVersion ?? version,
    ...(prior && { originalIssuedAt: prior.snapshot.originalIssuedAt || prior.issuedAt,
      originalNumber: prior.snapshot.originalNumber || prior.prescriptionNumber,
      versionNumber: (prior.snapshot.versionNumber || 1) + 1 }),
    doctor, patient: { id: patient._id, name: patient.name },
    clinical: clinicalInput(row.clinical), ...(row.consultationId && { consultationId: row.consultationId }), appointmentId: String(visit._id), appointmentDate: visit.date, consultationType: visit.type,
    logo: prior ? imageUri(prior.logo, prior.logoType) : await resolveLogo(org, settings, template),
    signature: issuing ? imageUri(professional?.signature, professional?.signatureType) : undefined,
  };
}

const preview = handler(async (req, res) => {
  const row = await record(req, { status: "draft" });
  const context = await draftContext(req, row, false);
  if (req.query.format === "pdf") {
    return sendPdf(res, await renderPrescription({ ...context, mark: "DRAFT — NOT VALID FOR MEDICAL USE" }), "Prescription_Draft");
  }
  ok(res, documentHtml({ ...context, mark: "DRAFT — NOT VALID FOR MEDICAL USE" }));
});

const finalize = handler(async (req, res) => {
  const row = await record(req);
  if (row.status === "issued") return ok(res, await presentation(row));
  if (row.status !== "draft" || req.body.confirmed !== true || req.body.revision !== row.revision) throw conflict();
  const context = await draftContext(req, row, true);
  const { medicines, observations, diagnosis, advice } = context.clinical;
  const incomplete = medicines.flatMap((item, index) =>
    !item.name || !item.dose || !item.frequency || !item.duration ? [index + 1] : []);
  if (incomplete.length) {
    throw problem("Complete name, dose, frequency and duration for medicine rows: " + incomplete.join(", ") + ".");
  }
  if (!medicines.length && !observations && !diagnosis && !advice) {
    throw problem("Enter clinical information before issuing.");
  }
  const number = "RX-" + randomUUID().toUpperCase();
  const issuedAt = new Date();
  const pdf = await renderPrescription({ ...context, number: context.originalNumber || number, issuedAt });
  // Recheck clinical scope and professional eligibility after the document render.
  const current = await draftContext(req, row, true);
  const versionFields = (item) => JSON.stringify({
    doctor: item.doctor, patient: item.patient, settings: item.settings, version: item.templateVersion,
    logo: item.logo, signature: item.signature,
  });
  if (versionFields(current) !== versionFields(context)) throw conflict();
  const { logo, signature: signedImage, clinical, ...snapshot } = context;
  snapshot.hasLogo = Boolean(logo);
  snapshot.hasSignature = Boolean(signedImage);
  const logoParts = logo?.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
  const logoSnapshot = logoParts ? { logo: Buffer.from(logoParts[2], "base64"), logoType: logoParts[1] } : {};
  const saved = await mongoose.connection.transaction(async (session) => {
    const finalized = await Prescription.findOneAndUpdate({
      _id: row._id, doctorId: req.user._id, status: "draft", revision: row.revision,
    }, { $set: { status: "issued", prescriptionNumber: number, issuedAt, clinical, snapshot, pdf, ...logoSnapshot } }, { new: true, session });
    if (finalized) await audit(req, row.organizationId, row._id, "prescription.issued", session);
    return finalized;
  });
  if (!saved) {
    const issued = await Prescription.findOne({ _id: row._id, doctorId: req.user._id, status: "issued" });
    if (issued) return ok(res, await presentation(issued));
    throw conflict();
  }
  req.io?.to(String(row.patientId)).emit("prescription:issued", { id: String(row._id), ...(row.previousPrescriptionId && { previousId: String(row.previousPrescriptionId), edited: true }) });
  ok(res, await presentation(saved));
});

const revoke = handler(async (req, res) => {
  const row = await record(req, { status: "issued" });
  const reason = safeText(req.body.reason, 500);
  if (req.body.confirmed !== true || !reason) throw problem("Confirm revocation and provide a reason.");
  const saved = await mongoose.connection.transaction(async (session) => {
    const changed = await Prescription.findOneAndUpdate({ _id: row._id, status: "issued", doctorId: req.user._id },
      { $set: { status: "revoked", revokedAt: new Date(), revocationReason: reason } }, { new: true, session });
    if (!changed) throw conflict();
    await audit(req, row.organizationId, row._id, "prescription.revoked", session);
    return changed;
  });
  ok(res, await presentation(saved));
});

const discard = handler(async (req, res) => {
  const row = await record(req, { status: "draft" });
  await organization(req);
  const deleted = await Prescription.deleteOne({ _id: row._id, doctorId: req.user._id, status: "draft", revision: row.revision });
  if (!deleted.deletedCount) throw conflict();
  await audit(req, row.organizationId, row._id, "draft.discarded");
  ok(res, { id: row._id });
});

const list = handler(async (req, res) => {
  const filter = entitled(req);
  for (const [parameter, field] of [["doctorId", "doctorId"], ["organizationId", "organizationId"]]) {
    if (req.query[parameter] === undefined) continue;
    if (!validId(req.query[parameter])) throw problem("Invalid prescription filter.");
    if (parameter === "doctorId" && req.user.role === "doctor") continue;
    filter[field] = req.query[parameter];
  }
  if (["online", "opd"].includes(req.query.type)) filter.consultationType = req.query.type;
  if (["draft", "issued", "revoked", "superseded"].includes(req.query.status) && !(req.user.role === "patient" && req.query.status === "draft")) {
    filter.status = req.query.status;
  }
  if (req.query.status !== "draft" || req.user.role === "patient") {
    const revisions = await Prescription.distinct("previousPrescriptionId",
      entitled(req, { status: { $in: ["issued", "revoked"] }, previousPrescriptionId: { $exists: true } }));
    if (["issued", "superseded"].includes(req.query.status) || req.query.upcoming === "true") filter.status = "issued";
    filter._id = req.query.status === "superseded" ? { $in: revisions } : { $nin: revisions };
  }
  if (req.query.upcoming === "true") {
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    filter["clinical.followUpDate"] = { $gte: today };
  }
  const dateField = req.user.role === "patient" ? "issuedAt" : "createdAt";
  for (const [key, operator] of [["from", "$gte"], ["to", "$lte"]]) {
    const value = req.query[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw problem("Invalid prescription filter.");
    const date = new Date(value + (operator === "$gte" ? "T00:00:00+05:30" : "T23:59:59.999+05:30"));
    if (Number.isNaN(date.getTime())) throw problem("Invalid prescription filter.");
    filter[dateField] = { ...filter[dateField], [operator]: date };
  }
  if (typeof req.query.search === "string" && req.query.search.trim()) {
    const literal = req.query.search.trim().slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(literal, "i");
    filter.$or = [{ prescriptionNumber: regex }, { patientName: regex }, { "snapshot.patient.name": regex }, { "snapshot.doctor.name": regex }, { "snapshot.settings.name": regex }];
  }
  const page = Math.max(1, Math.min(1000, Number.parseInt(req.query.page, 10) || 1));
  const sort = req.query.upcoming === "true" ? { "clinical.followUpDate": 1, _id: 1 } : { [dateField]: -1, _id: -1 };
  const rows = await Prescription.find(filter).sort(sort)
    .skip((page - 1) * 30).limit(31)
    .select("doctorId patientId organizationId appointmentId status consultationType prescriptionNumber snapshot issuedAt createdAt previousPrescriptionId clinical.followUpDate")
    .populate("patientId", "name")
    .populate("doctorId", "name avatar");
  const data = await Promise.all(rows.slice(0, 30).map(async (row) => {
    const item = await presentation(row);
    item.patientName = item.snapshot?.patient?.name || item.patientId?.name;
    item.doctorName = item.snapshot?.doctor?.name || item.doctorId?.name;
    item.doctorAvatar = item.doctorId?.avatar;
    item.followUpDate = item.clinical?.followUpDate;
    item.patientId = item.patientId?._id;
    item.doctorId = item.doctorId?._id;
    delete item.clinical;
    return item;
  }));
  const facets = req.user.role === "patient" && req.query.upcoming !== "true" ? await Prescription.aggregate([
    { $match: { patientId: req.user._id, status: { $in: ["issued", "revoked"] } } },
    { $facet: {
      doctors: [{ $group: { _id: "$doctorId", name: { $last: "$snapshot.doctor.name" } } }, { $sort: { name: 1 } }, { $limit: 250 }],
      organizations: [{ $group: { _id: "$organizationId", name: { $last: "$snapshot.settings.name" } } }, { $sort: { name: 1 } }, { $limit: 250 }],
    } },
  ]) : [];
  ok(res, { rows: data, page, hasMore: rows.length > 30, filters: facets[0] });
});

const get = handler(async (req, res) => {
  const row = await record(req);
  const data = await presentation(row);
  if (row.status !== "draft") {
    const versions = await Prescription.find(entitled(req, {
      appointmentId: row.appointmentId, organizationId: row.organizationId,
      doctorId: row.doctorId, patientId: row.patientId, status: { $in: ["issued", "revoked"] },
    })).sort({ issuedAt: -1, _id: -1 }).limit(50).select("issuedAt status prescriptionNumber");
    data.versions = versions.map((version, index) => ({
      _id: version._id, issuedAt: version.issuedAt, prescriptionNumber: version.prescriptionNumber,
      status: index === 0 ? version.status : "superseded",
    }));
  }
  if (row.status === "draft") {
    const patient = await User.findById(row.patientId).select("name");
    data.patientName = patient?.name;
  } else {
    await audit(req, row.organizationId, row._id, "prescription.viewed");
  }
  ok(res, data);
});

const download = handler(async (req, res) => {
  const row = await record(req, { status: { $in: ["issued", "revoked"] } }, true);
  if (!row.pdf) throw missing();
  await audit(req, row.organizationId, row._id, "prescription.downloaded");
  sendPdf(res, row.pdf, "Prescription_" + row.prescriptionNumber);
});

const branding = handler(async (req, res) => {
  if (!validId(req.query.id)) throw missing();
  const row = await Prescription.findOne(entitled(req, {
    _id: req.query.id, status: { $in: ["issued", "revoked"] },
  })).select("+logo +logoType");
  if (!row?.logo || !["image/png", "image/jpeg", "image/webp"].includes(row.logoType)) throw missing();
  res.set("X-Content-Type-Options", "nosniff").type(row.logoType).send(Buffer.from(row.logo));
});

module.exports = { readTemplate, saveTemplate, uploadLogo, sample, readProfessional, saveProfessional,
  verifyProfessional, uploadSignature: signature(false), removeSignature: signature(true),
  create, update, preview, finalize, revoke, discard, list, get, download, branding };
