const express = require("express");
const { protect, allowRoles } = require("../middleware/authMiddleware");
const controller = require("../controllers/prescriptionController");

const router = express.Router();
const organizationAdmin = allowRoles("clinic_admin");
const doctor = allowRoles("doctor");
const participant = allowRoles("doctor", "patient");
const image = express.raw({ type: ["image/png", "image/jpeg", "image/webp"], limit: "2mb", inflate: false });

router.use(protect);
router.get("/template", organizationAdmin, controller.readTemplate);
router.put("/template", organizationAdmin, controller.saveTemplate);
router.post("/template/logo", organizationAdmin, image, controller.uploadLogo);
router.post("/template/sample", organizationAdmin, controller.sample);
router.get("/professional", allowRoles("clinic_admin", "doctor"), controller.readProfessional);
router.put("/professional", doctor, controller.saveProfessional);
router.put("/professional/verify", organizationAdmin, controller.verifyProfessional);
router.post("/professional/signature", doctor, image, controller.uploadSignature);
router.delete("/professional/signature", doctor, controller.removeSignature);
router.get("/", participant, controller.list);
router.post("/", doctor, controller.create);
router.get("/detail", participant, controller.get);
router.put("/draft", doctor, controller.update);
router.delete("/draft", doctor, controller.discard);
router.get("/preview", doctor, controller.preview);
router.put("/finalize", doctor, controller.finalize);
router.put("/revoke", doctor, controller.revoke);
router.get("/document", participant, controller.download);
router.get("/branding", participant, controller.branding);

module.exports = router;
