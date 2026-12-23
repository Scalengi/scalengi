import { describe, expect, it } from "vitest";
import { supportedLocales } from "@scalengi/contracts";
import {
  loadCatalog,
  setActiveCatalog,
  sourceCatalog,
  translate,
} from "../src/shared/i18n/catalog.js";
import { fr } from "../src/shared/i18n/messages/fr.js";
import {
  browserLocale,
  localeNames,
  resolveLocale,
} from "../src/shared/i18n/public.js";
import { ApiError, errorMessage } from "../src/shared/api.js";

type Tree = { readonly [key: string]: string | Tree };
function leaves(tree: Tree, prefix = ""): Map<string, string> {
  const found = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    if (typeof value === "string") found.set(prefix + key, value);
    else
      for (const [path, text] of leaves(value, `${prefix}${key}.`))
        found.set(path, text);
  }
  return found;
}
const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

describe("catalogs", () => {
  const source = leaves(fr);
  for (const locale of supportedLocales) {
    it(`${locale} has the source keys, non-empty texts and the same parameters`, async () => {
      const catalog = leaves((await loadCatalog(locale)).messages as Tree);
      expect([...catalog.keys()].sort()).toEqual([...source.keys()].sort());
      for (const [key, text] of catalog) {
        expect(text.trim(), key).not.toBe("");
        expect(placeholders(text), key).toEqual(
          placeholders(source.get(key) ?? ""),
        );
      }
    });
  }
  it("names every shipped language in its own words", () => {
    expect(Object.keys(localeNames).sort()).toEqual(
      [...supportedLocales].sort(),
    );
  });
});

describe("translate", () => {
  it("interpolates parameters and keeps unknown ones visible", async () => {
    const en = await loadCatalog("en");
    expect(translate(en, "common.edit", { name: "Billing" })).toBe(
      "Edit Billing",
    );
    expect(translate(sourceCatalog, "common.edit")).toBe("Modifier {name}");
  });
});

describe("locale resolution", () => {
  const languages = {
    available: ["fr", "es"] as const,
    default: "es" as const,
  };
  it("follows a personal choice the organization offers", () => {
    expect(resolveLocale("fr", { ...languages, available: ["fr", "es"] })).toBe(
      "fr",
    );
  });
  it("falls back to the organization default otherwise", () => {
    expect(resolveLocale("en", { ...languages, available: ["fr", "es"] })).toBe(
      "es",
    );
    expect(
      resolveLocale("organization", { ...languages, available: ["fr", "es"] }),
    ).toBe("es");
  });
  it("uses the first shipped browser language before any organization", () => {
    expect(browserLocale(["it-IT", "es-MX", "en"])).toBe("es");
    expect(browserLocale(["de-AT", "en"])).toBe("de");
    // Otherwise the instance language: English on a fresh installation.
    expect(browserLocale(["it-IT"])).toBe("en");
    expect(browserLocale([])).toBe("en");
    expect(browserLocale(["it-IT"], "fr")).toBe("fr");
  });
});

describe("API error messages", () => {
  it("follow the active catalog", async () => {
    setActiveCatalog(await loadCatalog("es"));
    expect(errorMessage(new ApiError("FORBIDDEN", 403))).toBe(
      "No tiene permisos para esta acción.",
    );
    expect(errorMessage(new ApiError("SOMETHING_NEW", 400))).toBe(
      "No se pudo realizar el cambio.",
    );
    expect(errorMessage(new Error("offline"))).toBe(
      "La plataforma no está disponible. Inténtelo de nuevo.",
    );
    setActiveCatalog(sourceCatalog);
    expect(errorMessage(new ApiError("FORBIDDEN", 403))).toBe(
      "Vous n’avez pas les droits pour cette action.",
    );
  });
});
