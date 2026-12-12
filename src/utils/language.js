const languageNames = Object.freeze({ en: "English", hi: "Hindi", mr: "Marathi", gu: "Gujarati" });

function languageCode(value) {
  if (typeof value !== "string") return "en";
  const normalized = value.trim().toLowerCase();
  return Object.keys(languageNames).find((code) =>
    code === normalized || languageNames[code].toLowerCase() === normalized
  ) || "en";
}

module.exports = { languageCode, languageNames };
