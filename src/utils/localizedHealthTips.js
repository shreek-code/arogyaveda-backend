const { languageCode } = require("./language");

const localizedFields = ["title", "category", "excerpt", "content"];
const builtInTips = [
  {
    title: "Build a calm morning routine",
    category: "Daily Wellness",
    excerpt: "Start your day with water, gentle movement and a few quiet minutes.",
    readMinutes: 3,
    translations: {
      hi: { title: "सुबह की शांत दिनचर्या बनाएँ", category: "दैनिक स्वास्थ्य", excerpt: "दिन की शुरुआत पानी, हल्की गतिविधि और कुछ शांत मिनटों से करें।" },
      mr: { title: "सकाळची शांत दिनचर्या तयार करा", category: "दैनंदिन आरोग्य", excerpt: "दिवसाची सुरुवात पाणी, हलकी हालचाल आणि काही शांत मिनिटांनी करा." },
      gu: { title: "સવારની શાંત દિનચર્યા બનાવો", category: "દૈનિક સ્વાસ્થ્ય", excerpt: "દિવસની શરૂઆત પાણી, હળવી હલનચલન અને થોડી શાંત મિનિટોથી કરો." },
    },
  },
  {
    title: "Make meals mindful",
    category: "Nutrition",
    excerpt: "Slow down and aim for balanced, varied meals.",
    readMinutes: 4,
    translations: {
      hi: { title: "ध्यानपूर्वक भोजन करें", category: "पोषण", excerpt: "धीरे खाएँ और संतुलित, विविध भोजन लेने की कोशिश करें।" },
      mr: { title: "जाणीवपूर्वक जेवा", category: "पोषण", excerpt: "सावकाश जेवा आणि संतुलित, वैविध्यपूर्ण आहार घेण्याचा प्रयत्न करा." },
      gu: { title: "ધ્યાનપૂર્વક ભોજન કરો", category: "પોષણ", excerpt: "ધીમે જમો અને સંતુલિત, વિવિધ ભોજન લેવાનો પ્રયત્ન કરો." },
    },
  },
  {
    title: "Protect your sleep routine",
    category: "Sleep",
    excerpt: "Keep a consistent bedtime and a comfortable sleep space.",
    readMinutes: 3,
    translations: {
      hi: { title: "अपनी नींद की दिनचर्या बनाए रखें", category: "नींद", excerpt: "सोने का समय नियमित रखें और सोने की जगह आरामदायक बनाएँ।" },
      mr: { title: "झोपेची दिनचर्या जपा", category: "झोप", excerpt: "झोपण्याची वेळ नियमित ठेवा आणि झोपेची जागा आरामदायक ठेवा." },
      gu: { title: "ઊંઘની દિનચર્યા જાળવો", category: "ઊંઘ", excerpt: "સૂવાનો સમય નિયમિત રાખો અને સૂવાની જગ્યા આરામદાયક રાખો." },
    },
  },
];

function localizedTip(record, requestedLanguage) {
  const code = languageCode(requestedLanguage);
  const tip = record.toObject ? record.toObject() : { ...record };
  const { translations, ...data } = tip;


  // Recognize unchanged legacy sample fields without rewriting stored records.
  const sample = builtInTips.find((item) =>
    item.title === tip.title && item.excerpt === tip.excerpt && item.category === tip.category
  );
  const fallbackFields = [];
  for (const field of localizedFields) {
    const translated = translations?.[code]?.[field] || sample?.translations[code]?.[field];
    if (typeof translated === "string" && translated.trim()) data[field] = translated;
    else if (code !== "en" && typeof data[field] === "string" && data[field].trim()) fallbackFields.push(field);
  }
  return { ...data, fallbackFields };
}

module.exports = { builtInTips, localizedTip };
