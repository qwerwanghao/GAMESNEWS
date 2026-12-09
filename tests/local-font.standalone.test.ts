// Failure modes: startup overwrites the saved choice, malformed/unavailable storage breaks the
// document, denied writes prevent even an in-tab choice, or version-1 backups lose/replace a preference.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { APPEARANCE_BOOT_SCRIPT, exportBundle, getFontPreference, getLangPreference, importBundle, KEYS, setFontPreference, setLangPreference } from "../apps/web/app/lib/local-state.ts";

class MemoryStorage {
  values = new Map<string, string>();
  denied = false;
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { if (this.denied) throw new Error("full"); this.values.set(key, value); }
  removeItem(key: string) { if (this.denied) throw new Error("full"); this.values.delete(key); }
}
const store = new MemoryStorage();
Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: store, sessionStorage: new MemoryStorage() } });

test("appearance startup applies a saved browser font before rendering and safely handles invalid storage", () => {
  for (const font of ["browser", "bad", null, "denied"]) {
    const attributes: Record<string, string> = {};
    runInNewContext(APPEARANCE_BOOT_SCRIPT, {
      URLSearchParams,
      location: { search: "" },
      localStorage: { getItem: (key: string) => { if (font === "denied") throw new Error("blocked"); return key === KEYS.font ? font : key === KEYS.theme ? "dark" : null; } },
      window: { matchMedia: () => ({ matches: false }) },
      document: { documentElement: { lang: "", setAttribute: (key: string, value: string) => { attributes[key] = value; } }, querySelectorAll: () => [] },
    });
    assert.equal(attributes["data-lang"], "en");
    assert.equal(attributes["data-font"], font === "browser" ? "browser" : "system");
    assert.equal(attributes["data-theme"], font === "denied" ? "light" : "dark");
  }
});

test("language startup prioritizes ?lang query param over localStorage and defaults to English", () => {
  const cases = [
    { search: "?lang=zh", stored: "en", expected: "zh", expectedHtmlLang: "zh-CN", expectedPersist: "zh" },
    { search: "?lang=en", stored: "zh", expected: "en", expectedHtmlLang: "en", expectedPersist: "en" },
    { search: "", stored: "zh", expected: "zh", expectedHtmlLang: "zh-CN", expectedPersist: null },
    { search: "?lang=fr", stored: null, expected: "en", expectedHtmlLang: "en", expectedPersist: null },
  ];
  for (const c of cases) {
    const attributes: Record<string, string> = {};
    const htmlEl = { lang: "", setAttribute: (key: string, value: string) => { attributes[key] = value; } };
    let persisted: string | null = null;
    runInNewContext(APPEARANCE_BOOT_SCRIPT, {
      URLSearchParams,
      location: { search: c.search },
      localStorage: {
        getItem: (key: string) => (key === KEYS.lang ? c.stored : null),
        setItem: (key: string, value: string) => { if (key === KEYS.lang) persisted = value; },
      },
      window: { matchMedia: () => ({ matches: false }) },
      document: { documentElement: htmlEl, querySelectorAll: () => [] },
    });
    assert.equal(attributes["data-lang"], c.expected);
    assert.equal(htmlEl.lang, c.expectedHtmlLang);
    assert.equal(persisted, c.expectedPersist);
  }
});

test("font and language choices survive version-1 backups and denied writes without touching existing reader data", () => {
  setFontPreference("browser");
  setLangPreference("zh");
  assert.equal(getFontPreference(), "browser");
  assert.equal(getLangPreference(), "zh");
  const backup = exportBundle();
  assert.equal(backup.version, 1);
  assert.equal(backup.font, "browser");
  assert.equal(backup.lang, "zh");
  setFontPreference(null);
  setLangPreference(null);
  importBundle(JSON.stringify({ version: 1, starred: [], read: [], theme: "auto" }));
  assert.equal(getFontPreference(), null, "old backups remain valid");
  assert.equal(getLangPreference(), null, "old backups without lang leave language unset");
  importBundle(JSON.stringify(backup));
  assert.equal(getFontPreference(), "browser");
  assert.equal(getLangPreference(), "zh");
  importBundle(JSON.stringify({ ...backup, font: "system", lang: "en" }));
  assert.equal(getFontPreference(), "browser", "merging does not overwrite the reader's choice");
  assert.equal(getLangPreference(), "zh", "merging does not overwrite an existing language choice");
  setFontPreference(null);
  setLangPreference(null);
  store.denied = true;
  setFontPreference("browser");
  setLangPreference("zh");
  assert.equal(getFontPreference(), "browser", "a choice still works in this tab when persistence is blocked");
  assert.equal(getLangPreference(), "zh", "language choice works in-tab when persistence is blocked");
  setFontPreference(null);
  setLangPreference(null);
  assert.equal(getFontPreference(), null);
  assert.equal(getLangPreference(), null);
  store.denied = false;
});
