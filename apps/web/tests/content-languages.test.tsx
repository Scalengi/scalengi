// Names and texts in several languages (ADR 0057): what the page shows, marks and sends.
import { beforeAll, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import type { ContentLanguages, Locale } from "@scalengi/contracts";
import { loadCatalog } from "../src/shared/i18n/catalog.js";
import { I18nProvider } from "../src/shared/i18n/public.js";
import {
  ContentLanguagesContext,
  TranslationsSection,
  Untranslated,
  contentLocale,
  enteredTexts,
  filledTranslations,
  localizedItem,
  sameTranslations,
} from "../src/shared/content-languages.js";

const content: ContentLanguages = {
  enabled: true,
  reference: "fr",
  languages: ["en", "de"],
};
const render = (locale: Locale, children: ReactNode, value = content) =>
  renderToStaticMarkup(
    <I18nProvider locale={locale}>
      <ContentLanguagesContext value={value}>
        {children}
      </ContentLanguagesContext>
    </I18nProvider>,
  );

// The other languages are separate chunks, loaded before a page shows them.
beforeAll(async () => {
  await Promise.all([loadCatalog("en"), loadCatalog("es")]);
});

describe("content languages", () => {
  it("asks for the page's language only when it is translated into", () => {
    expect(contentLocale(content, "en")).toBe("en");
    expect(contentLocale(content, "fr")).toBeNull();
    expect(contentLocale(content, "es")).toBeNull();
    expect(contentLocale({ ...content, enabled: false }, "en")).toBeNull();
    expect(contentLocale(undefined, "en")).toBeNull();
  });
  it("lays a translation over the reference, text by text", () => {
    const item = {
      values: { title: "Zone client", summary: "Suivi", users: 3 },
      translations: { en: { title: "Customer area" } },
    };
    expect(localizedItem(item, "en").values).toEqual({
      title: "Customer area",
      summary: "Suivi",
      users: 3,
    });
    expect(localizedItem(item, "de")).toBe(item);
    expect(localizedItem(item, null)).toBe(item);
  });
  it("edits the texts as entered, never those of the page", () => {
    const entered = { name: "Achats", description: "" };
    expect(
      enteredTexts({ name: "Purchasing", description: "", reference: entered }),
    ).toEqual(entered);
    expect(enteredTexts(entered)).toEqual(entered);
  });
  it("sends and compares only the texts filled in", () => {
    expect(
      filledTranslations({ en: { name: "A", description: " " }, de: {} }),
    ).toEqual({ en: { name: "A" } });
    expect(sameTranslations(undefined, { en: { name: "" } })).toBe(true);
    expect(sameTranslations({ en: { name: "A" } }, {})).toBe(false);
  });
  it("marks a text still in the reference, and only that", () => {
    const mark = (locale: Locale, translations: object, text = "Achats") =>
      render(
        locale,
        <Untranslated of={{ translations }} field="name" text={text} />,
      );
    expect(mark("en", {})).toContain("FR");
    expect(mark("en", { en: { name: "Purchasing" } })).toBe("");
    expect(mark("en", {}, "")).toBe("");
    // The reference itself, and a language nobody translates into.
    expect(mark("fr", {})).toBe("");
    expect(mark("es", {})).toBe("");
  });
  it("offers one block per language, and nothing while the option is off", () => {
    const section = (
      <TranslationsSection
        fields={[
          { key: "name", label: "Nom", maxLength: 120, source: "Achats" },
        ]}
        value={{ en: { name: "Purchasing" } }}
        onChange={() => {}}
      />
    );
    const html = render("fr", section);
    expect(html).toContain('lang="en"');
    expect(html).toContain('lang="de"');
    expect(html).toContain("1 langue(s) complète(s) sur 2");
    expect(render("fr", section, { ...content, enabled: false })).toBe("");
  });
});
