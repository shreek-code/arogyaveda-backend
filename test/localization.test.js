const assert = require("node:assert/strict");
const { test } = require("node:test");
const HealthTip = require("../src/models/HealthTip");
const User = require("../src/models/User");
const wellnessController = require("../src/controllers/wellnessController");
const authController = require("../src/controllers/authController");
const { languageCode } = require("../src/utils/language");
const { builtInTips, localizedTip } = require("../src/utils/localizedHealthTips");

function response() {
  return { json(value) { return value; } };
}

test("language names and codes remain compatible and unsupported values fall back to English", () => {
  for (const [input, code] of [["English", "en"], [" Hindi ", "hi"], ["MR", "mr"], ["Gujarati", "gu"],
    [undefined, "en"], [[], "en"], ["French", "en"]]) {
    assert.equal(languageCode(input), code);
  }
});

test("localized wellness content falls back field by field without changing the original data", () => {
  const original = {
    title: "English title", category: "Daily Wellness", excerpt: "English excerpt", content: "Full English content",
    translations: { hi: { title: "हिन्दी शीर्षक" }, mr: { title: "मराठी शीर्षक" }, gu: { title: "ગુજરાતી શીર્ષક" } },
  };
  for (const language of ["hi", "mr", "gu"]) {
    const tip = localizedTip(original, language);
    assert.equal(tip.title, original.translations[language].title);
    assert.equal(tip.content, original.content);
    assert.deepEqual(tip.fallbackFields, ["category", "excerpt", "content"]);
    assert.equal(tip.translations, undefined);
  }
  assert.equal(localizedTip(original).title, "English title");
  assert.deepEqual(localizedTip(original, "fr").fallbackFields, []);
  assert.equal(original.title, "English title");
  const { translations, ...legacy } = builtInTips[0];
  assert.equal(localizedTip(legacy, "gu").title, translations.gu.title);
  assert.equal(localizedTip(legacy, "hi").excerpt, translations.hi.excerpt);
});

test("wellness retains published filtering and ordering without seeding or exposing unpublished tips", async (t) => {
  let rows = [builtInTips[0]];
  let existing = true;
  t.mock.method(HealthTip, "find", (filter) => {
    assert.deepEqual(filter, { published: true });
    return { sort(order) { assert.deepEqual(order, { createdAt: -1 }); return this; },
      async limit(count) { assert.equal(count, 50); return rows; } };
  });
  t.mock.method(HealthTip, "exists", async () => existing);
  t.mock.method(HealthTip, "insertMany", async () => assert.fail("A read must not insert tips."));
  const request = (language) => wellnessController.tips({ query: { language } }, response(), (error) => { throw error; });
  assert.equal((await request("mr")).data[0].title, builtInTips[0].translations.mr.title);
  rows = [];
  assert.deepEqual((await request("gu")).data, []);
  existing = false;
  assert.equal((await request("gu")).data[0].title, builtInTips[0].translations.gu.title);
});

test("profile preference updates the authenticated user without altering spoken languages", async (t) => {
  const users = new Map([["one", { language: "Hindi", languages: ["Hindi", "English"] }],
    ["two", { language: "Marathi", languages: ["Marathi"] }]]);
  t.mock.method(User, "findByIdAndUpdate", (id, change) => ({ async select() {
    const user = users.get(id);
    Object.assign(user, change.$set);
    return { toObject: () => ({ ...user }) };
  } }));
  const update = (value) => authController.updateProfile({ user: { _id: "one" }, body: { language: value } }, response(), (error) => { throw error; });
  assert.equal((await update("gu")).user.language, "Gujarati");
  assert.deepEqual(users.get("one").languages, ["Hindi", "English"]);
  assert.equal(users.get("two").language, "Marathi");
  assert.equal((await update("unsupported")).user.language, "English");
});
