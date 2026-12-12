const { I18n } = require("i18n");

const locales = ["vi", "en"];
const i18n = new I18n({
  locales,
  defaultLocale: "vi",
  directory: "/",
  staticCatalog: {
    vi: require("../locales/vi.json"),
    en: require("../locales/en.json"),
  },
  updateFiles: false,
});

const englishCatalog = i18n.getCatalog("en");
const englishTemplates = Object.keys(englishCatalog)
  .filter((phrase) => phrase.includes("%s"))
  .map((phrase) => {
    const pattern = phrase.split("%s")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("(.+?)");
    return { phrase, pattern: new RegExp(`^${pattern}$`, "s") };
  });

function localize(req, res, next) {
  res.vary("Accept-Language");
  const locale = req.get("Accept-Language") && req.acceptsLanguages(locales);
  const translate = (phrase, ...values) =>
    i18n.__({ phrase, locale: locale || "vi" }, ...values);
  res.translate = translate;

  if (locale) {
    res.set("Content-Language", locale);
    const catalog = i18n.getCatalog(locale);
    const translateKnown = (value) => {
      if (typeof value !== "string") return value;
      if (Object.hasOwn(catalog, value)) return translate(value);
      if (locale === "en") {
        for (const { phrase, pattern } of englishTemplates) {
          const match = pattern.exec(value);
          if (match) return translate(phrase, ...match.slice(1));
        }
      }
      return value;
    };
    const json = res.json;

    res.json = function localizedJson(body) {
      if (!body || Array.isArray(body) || typeof body !== "object") {
        return json.call(this, body);
      }

      const response = { ...body };
      for (const key of ["message", "error"]) {
        if (Object.hasOwn(response, key)) response[key] = translateKnown(response[key]);
      }
      if (Array.isArray(response.errors)) {
        response.errors = response.errors.map(translateKnown);
      }
      return json.call(this, response);
    };
  }

  next();
}

module.exports = localize;
