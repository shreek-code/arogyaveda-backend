const { chromium } = require("playwright-core");
const fs = require("node:fs");

const defaults = {
  layout: "classic", paper: "A4", language: "en", primary: "#245a42", accent: "#876739",
  secondary: "#edf3eb", heading: "#19372b", text: "#26372d", header: "#ffffff", footer: "#f6f8f4",
  border: "#b8cbbf", borderWidth: 1, font: "sans", headingSize: 24, bodySize: 11,
  logoSize: 52, logoAlign: "left", headerAlign: "left", spacing: 13, margin: 15,
  watermark: "none", opacity: 0.06, watermarkSize: 130, watermarkPosition: "center",
  pageNumbers: true, footerLine: true, logoSource: "organization",
};
const textSettings = ["name", "tagline", "address", "city", "state", "postalCode", "phone", "email", "website", "footerText", "approvedInstructions", "thankYou"];
const colors = ["primary", "accent", "secondary", "heading", "text", "header", "footer", "border"];
const options = {
  layout: ["classic", "modern", "minimal", "ayurvedic"], paper: ["A4", "A5"],
  language: ["en", "hi", "mr", "gu"], font: ["sans", "serif"],
  logoAlign: ["left", "center", "right"], headerAlign: ["left", "center", "right"],
  watermark: ["none", "rx", "logo"], watermarkPosition: ["center", "bottom"],
  logoSource: ["none", "organization", "custom"],
};
const limits = { borderWidth: [0, 4], headingSize: [16, 32], bodySize: [9, 15], logoSize: [32, 105],
  spacing: [6, 26], margin: [10, 25], opacity: [0.01, 0.09], watermarkSize: [50, 220] };
const clinicalFields = ["chiefComplaints", "observations", "diagnosis", "notes", "advice", "diet", "lifestyle",
  "tests", "followUpDate", "followUpTime", "followUpInstructions"];
const medicineFields = ["name", "strength", "formulation", "dose", "route", "frequency", "duration", "quantity", "instructions"];

function problem(message, status = 400) {
  return Object.assign(new Error(message), { prescriptionStatus: status });
}

function safeText(value, max) {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > max || /[\x00-\x08\x0b-\x1f\x7f]/.test(value)) {
    throw problem("Invalid or oversized prescription field.");
  }
  return value.trim();
}

function templateSettings(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw problem("Invalid prescription template.");
  const result = { ...defaults };
  for (const key of textSettings) result[key] = safeText(input[key], 360);
  for (const key of colors) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "string" || !/^#[0-9a-f]{6}$/i.test(input[key])) throw problem("Invalid template color.");
    result[key] = input[key];
  }
  for (const [key, accepted] of Object.entries(options)) {
    if (input[key] === undefined) continue;
    if (!accepted.includes(input[key])) throw problem("Invalid template option.");
    result[key] = input[key];
  }
  for (const [key, [min, max]] of Object.entries(limits)) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "number" || !Number.isFinite(input[key]) || input[key] < min || input[key] > max) throw problem("Invalid template measurement.");
    result[key] = input[key];
  }
  for (const key of ["pageNumbers", "footerLine"]) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "boolean") throw problem("Invalid template option.");
    result[key] = input[key];
  }
  return result;
}

function clinicalInput(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw problem("Invalid prescription content.");
  const result = Object.fromEntries(clinicalFields.map((key) => [key, safeText(input[key], 2000)]));
  if (result.followUpDate) {
    const date = new Date(result.followUpDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(result.followUpDate) || Number.isNaN(date.getTime()) ||
        date.toISOString().slice(0, 10) !== result.followUpDate) throw problem("Invalid follow-up date.");
  }
  if (result.followUpTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(result.followUpTime)) throw problem("Invalid follow-up time.");
  if (input.medicines !== undefined && (!Array.isArray(input.medicines) || input.medicines.length > 40)) throw problem("Use up to 40 medicine rows.");
  result.medicines = (input.medicines || []).map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw problem("Invalid medicine row.");
    return Object.fromEntries(medicineFields.map((key) => [key, safeText(row[key], key === "instructions" ? 850 : 160)]));
  }).filter((row) => Object.values(row).some(Boolean));
  result.language = options.language.includes(input.language) ? input.language : "en";
  return result;
}

const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));

const documentLabels = {
  en: ["Prescription","Patient","Registration","Clinical information","Medicine","Dose","Frequency","Duration","Instructions","Follow-up","Issued by"],
  hi: ["पर्चा","मरीज़","पंजीकरण","नैदानिक जानकारी","दवा","खुराक","आवृत्ति","अवधि","निर्देश","अनुवर्ती","जारीकर्ता"],
  mr: ["औषधपत्र","रुग्ण","नोंदणी","वैद्यकीय माहिती","औषध","मात्रा","वारंवारता","कालावधी","सूचना","पुढील भेट","जारी करणारे"],
  gu: ["પ્રિસ્ક્રિપ્શન","દર્દી","નોંધણી","ક્લિનિકલ માહિતી","દવા","માત્રા","આવર્તન","અવધિ","સૂચનાઓ","ફોલો-અપ","જારી કરનાર"],
};
const clinicalLabels = {
  en: ["Chief complaints", "Observations", "Diagnosis", "Patient notes", "Advice", "Diet", "Lifestyle", "Recommended tests"],
  hi: ["मुख्य शिकायतें", "अवलोकन", "निदान", "मरीज़ के लिए नोट्स", "सलाह", "आहार", "जीवनशैली", "सुझाई गई जाँच"],
  mr: ["मुख्य तक्रारी", "निरीक्षणे", "निदान", "रुग्णासाठी नोंदी", "सल्ला", "आहार", "जीवनशैली", "सुचवलेल्या चाचण्या"],
  gu: ["મુખ્ય ફરિયાદો", "નિરીક્ષણો", "નિદાન", "દર્દી માટે નોંધો", "સલાહ", "આહાર", "જીવનશૈલી", "સૂચવેલા પરીક્ષણો"],
};

function readableText(color, background) {
  function luminance(hex) {
    const rgb = hex.slice(1).match(/../g).map((pair) => {
      const channel = Number.parseInt(pair, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  }
  const light = luminance(background);
  const ink = luminance(color);
  if ((Math.max(light, ink) + 0.05) / (Math.min(light, ink) + 0.05) >= 4.5) return color;
  return (light + 0.05) / 0.05 >= 4.5 ? "#000000" : "#ffffff";
}

function documentHtml({ settings: input, doctor, patient, clinical, number, issuedAt, appointmentId, appointmentDate,
  consultationType, logo, signature, mark }) {
  const s = templateSettings(input);
  const t = documentLabels[clinical.language] || documentLabels[s.language];
  const labels = clinicalLabels[clinical.language] || clinicalLabels[s.language];
  const image = (source, css) => source ? `<img class="${css}" src="${escape(source)}" alt="">` : "";
  const watermark = s.watermark === "logo" ? image(logo, "watermark") : s.watermark === "rx" ? '<div class="watermark">Rx</div>' : "";
  const detail = (entries) => entries.filter(Boolean).map((value) => `<p>${escape(value)}</p>`).join("");
  const labelled = (keys, offset = 0) => keys.map((key, index) =>
    clinical[key] ? `<p><b>${escape(labels[offset + index])}</b> ${escape(clinical[key])}</p>` : "").join("");
  const assessment = labelled(["chiefComplaints", "observations", "diagnosis", "notes"]);
  const cells = clinical.medicines.map((row, index) => `<tr><td>${index + 1}</td>
    <td>${escape([row.name, row.strength, row.formulation].filter(Boolean).join(" · "))}</td>
    <td>${escape([row.dose, row.route].filter(Boolean).join(" · "))}</td><td>${escape(row.frequency)}</td>
    <td>${escape(row.duration)}</td><td>${escape([row.quantity, row.instructions].filter(Boolean).join(" · "))}</td></tr>`).join("");
  const clinician = `<div class="clinician"><b>${escape(doctor.name)}</b>${detail([doctor.qualification, doctor.specialty,
    [t[2], doctor.registration, doctor.authority].filter(Boolean).join(" · ")])}</div>`;
  return `<!doctype html><html lang="${clinical.language}"><meta charset="utf-8">
<style>
@page { size:${s.paper} portrait; margin:${s.margin}mm; }
*{box-sizing:border-box}body{margin:0;color:${readableText(s.text, "#ffffff")};font:${s.bodySize}pt Arial,"Noto Sans Devanagari","Noto Sans Gujarati",sans-serif;overflow-wrap:anywhere;print-color-adjust:exact}
h1,h2{color:${readableText(s.heading, "#ffffff")};font-family:${s.font === "serif" ? 'Georgia,"Noto Serif Devanagari","Noto Serif Gujarati",serif' : 'inherit'};margin:0 0 6pt}
h1{font-size:${s.headingSize}pt}h2{font-size:1.18em}p{margin:2pt 0;white-space:pre-wrap}
header{padding:10pt;background:${s.header};color:${readableText(s.text, s.header)};border-bottom:${s.borderWidth + 1}pt solid ${s.primary};text-align:${s.headerAlign}}
header h1{color:${readableText(s.heading, s.header)}}
.logo{display:block;width:${s.logoSize}pt;height:${s.logoSize}pt;object-fit:contain;
margin-inline:${s.logoAlign === "center" ? "auto" : s.logoAlign === "right" ? "auto 0" : "0 auto"}}
section,table,footer{margin-top:${s.spacing}pt}section,footer{break-inside:avoid}
.meta{background:${s.secondary};padding:8pt;border-inline-start:3pt solid ${s.accent}}
.meta,.modern .clinician,th{color:${readableText(s.text, s.secondary)}} .meta h2{color:${readableText(s.heading, s.secondary)}}
table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:.9em}
th,td{text-align:left;padding:4pt;border-bottom:${s.borderWidth}pt solid ${s.border};vertical-align:top}th{background:${s.secondary}}tr{break-inside:avoid}
thead{display:table-header-group}.serial{width:7%}.instructions{width:24%}
.signature{display:block;width:100pt;height:46pt;object-fit:contain;object-position:left}
.mark{font-weight:bold;border:2px solid #8b2733;padding:8pt;margin-bottom:10pt;color:#8b2733}
.watermark{position:fixed;inset-inline-start:50%;top:${s.watermarkPosition === "bottom" ? "77%" : "45%"};transform:translate(-50%,-50%);width:${s.watermarkSize}pt;opacity:${s.opacity};font-size:${s.watermarkSize * .7}pt;color:${s.primary};text-align:center;z-index:-1}
footer{background:${s.footer};color:${readableText(s.text, s.footer)};padding:8pt;border-top:${s.footerLine ? s.borderWidth + 1 : 0}pt solid ${s.border}}
.modern header{display:flex;align-items:center;gap:12pt;border-left:8pt solid ${s.primary};border-bottom:0}.modern header .logo{margin:0}.modern header .masthead-copy{flex:1}
.modern .clinician{padding:8pt;background:${s.secondary}}
.minimal .masthead{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:12pt;align-items:start;border-bottom:1pt solid ${s.border};padding-bottom:8pt}
.minimal header{background:transparent;border:0;color:${readableText(s.text, "#ffffff")};padding:4pt 0}
.minimal header h1{color:${readableText(s.heading, "#ffffff")}}
.minimal .masthead section{margin:0}
.minimal .meta{background:transparent;border-bottom:1px solid ${s.border};border-inline-start:0;color:${readableText(s.text, "#ffffff")}}
.minimal .meta h2{color:${readableText(s.heading, "#ffffff")}}
.ayurvedic header{border:${s.borderWidth + 1}pt double ${s.accent};border-radius:12pt}
.ayurvedic .clinician{border-bottom:2pt solid ${s.accent};padding:8pt 0;display:flex;align-items:baseline;flex-wrap:wrap;gap:4pt 10pt}
</style><body class="${s.layout}">
${watermark}${mark ? `<div class="mark">${escape(mark)}</div>` : ""}
<div class="masthead"><header>${image(logo, "logo")}<div class="masthead-copy"><h1>${escape(s.name || t[0])}</h1>${detail([s.tagline, s.address, [s.city,s.state,s.postalCode].filter(Boolean).join(", "),
  [s.phone,s.email,s.website].filter(Boolean).join(" · ")])}</div></header>
<section>${clinician}</section></div>
<section class="meta"><h2>${escape(t[0])} ${escape(number)}</h2>${detail([issuedAt ? new Intl.DateTimeFormat((clinical.language || "en") + "-IN", {
  timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short",
}).format(new Date(issuedAt)) + " IST" : "", [consultationType === "opd" ? "OPD" : consultationType ? "Online" : "",
  appointmentDate ? new Intl.DateTimeFormat(clinical.language + "-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date(appointmentDate)) : "",
  appointmentId].filter(Boolean).join(" · ")])}
<p><b>${escape(t[1])}</b> ${escape(patient.name)} ${escape(patient.id || "")}</p></section>
${assessment ? `<section><h2>${escape(t[3])}</h2>${assessment}</section>` : ""}
${cells ? `<table><thead><tr><th class="serial">#</th>${t.slice(4,9).map((label,index) => `<th class="${index === 4 ? "instructions" : ""}">${escape(label)}</th>`).join("")}</tr></thead><tbody>${cells}</tbody></table>` : ""}
${labelled(["advice", "diet", "lifestyle", "tests"], 4)}
${clinical.followUpDate || clinical.followUpInstructions ? `<section><h2>${escape(t[9])}</h2>${detail([[clinical.followUpDate,clinical.followUpTime].filter(Boolean).join(" · "),clinical.followUpInstructions])}</section>` : ""}
<section>${image(signature,"signature")}<p>${escape(t[10])} · ${escape(doctor.name)}</p><p>${escape(doctor.registration)}</p></section>
<footer>${detail([s.footerText,s.approvedInstructions,s.thankYou])}</footer></body></html>`;
}

let activeRenders = 0;
async function renderPrescription(context) {
  if (activeRenders >= 2) throw problem("Prescription PDF generation is busy. Try again.", 503);
  activeRenders += 1;
  const configured = process.env.PRESCRIPTION_CHROMIUM_PATH;
  const windowsChrome = "C:/Program Files/Google/Chrome/Application/chrome.exe";
  const executablePath = configured || (process.platform === "win32" && fs.existsSync(windowsChrome) ? windowsChrome : undefined);
  let browser;
  try {
    browser = await chromium.launch({ executablePath, headless: true, timeout: 15000 });
    const page = await browser.newPage({ javaScriptEnabled: false, offline: true });
    await page.route("**/*", (route) => route.abort());
    await page.setContent(documentHtml(context), { waitUntil: "load", timeout: 10000 });
    const numbered = context.settings.pageNumbers !== false;
    const pdf = await page.pdf({ format: context.settings.paper || "A4", preferCSSPageSize: true, printBackground: true,
      displayHeaderFooter: numbered, headerTemplate: "<span></span>",
      footerTemplate: '<div style="width:100%;text-align:center;font:9px Arial"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    if (pdf.length > 7 * 1024 * 1024) throw new Error("PDF exceeds bound");
    return pdf;
  } finally {
    try { await browser?.close(); } finally { activeRenders -= 1; }
  }
}

module.exports = { defaults, safeText, templateSettings, clinicalInput, problem, documentHtml, renderPrescription };
