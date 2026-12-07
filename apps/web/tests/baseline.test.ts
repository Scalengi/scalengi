import { expect, it } from "vitest";
import {
  pseudoLocaleEnabled,
  pseudoMessages,
  pseudoText,
} from "../src/shared/i18n/pseudo.js";
import { localize } from "../src/shared/i18n/localized.js";

// The recipe pseudo-language marks every catalog text and keeps placeholders.
it("marks, accents and lengthens a text without touching its parameters", () => {
  const text = pseudoText("Welcome to Scalengi, {name}");
  expect(text.startsWith("⟦") && text.endsWith("⟧")).toBe(true);
  expect(text).toContain("{name}");
  expect(text).not.toContain("Welcome");
  expect(text.length).toBeGreaterThan("⟦Welcome to Scalengi, {name}⟧".length);
  expect(pseudoText("")).toBe("");
});

it("transforms every message and plural form of a catalog", () => {
  const messages = pseudoMessages({
    common: { save: "Save" },
    count: { one: "{count} item", other: "{count} items" },
  });
  expect(messages.common.save).toMatch(/^⟦.+⟧$/);
  expect(messages.count.one).toContain("{count}");
  expect(messages.count.other).toMatch(/^⟦.+⟧$/);
});

it("is off unless a recipe turns it on", () => {
  expect(pseudoLocaleEnabled).toBe(false);
  expect(localize({ fr: "Métamodèle", en: "Metamodel" }, "en")).toBe(
    "Metamodel",
  );
});
