import { describe, expect, it } from "vitest";
import { translate } from "../src/features/renderers/i18n.js";
import { viewLocale } from "../src/features/renderers/public.js";

describe("view texts in the interface language", () => {
  it("keeps French as the source and translates English and Spanish", () => {
    expect(translate("fr", "Couche inconnue")).toBe("Couche inconnue");
    expect(translate("en", "Couche inconnue")).toBe("Unknown layer");
    expect(translate("es", "Couche inconnue")).toBe("Capa desconocida");
  });
  it("falls back to English, then to the source, for a missing Spanish text", () => {
    expect(translate("es", "Mis à jour")).toBe("Updated");
    expect(translate("es", "texte inconnu")).toBe("texte inconnu");
  });
  it("maps the host language to a view language", () => {
    expect(viewLocale("es")).toBe("es");
    expect(viewLocale("en")).toBe("en");
    expect(viewLocale("fr")).toBe("fr");
    expect(viewLocale("de")).toBe("fr");
  });
});

it("reads sentiments as neutral codes, from codes or stored words in any language", async () => {
  const { sentimentCode, sentimentLabels } =
    await import("../src/features/renderers/types.js");
  const { translate } = await import("../src/features/renderers/i18n.js");
  expect(
    [
      "positive",
      "Positif",
      " positivo ",
      "Neutre",
      "NEUTRAL",
      "Négatif",
      "negativo",
      "Bof",
      "",
    ].map(sentimentCode),
  ).toEqual([
    "positive",
    "positive",
    "positive",
    "neutral",
    "neutral",
    "negative",
    "negative",
    null,
    null,
  ]);
  expect(translate("fr", sentimentLabels.negative)).toBe("Négatif");
  expect(translate("en", sentimentLabels.negative)).toBe("Negative");
  expect(translate("es", sentimentLabels.unknown)).toBe("Sin indicar");
});
