import { expect, it } from "vitest";
import { supportedLocales } from "@scalengi/contracts";
import { localize } from "../src/shared/i18n/localized.js";
import type { LocalizedText } from "../src/shared/i18n/localized.js";
import { ApiError, errorMessage, registerMessages } from "../src/shared/api.js";
import {
  loadCatalog,
  setActiveCatalog,
  sourceCatalog,
} from "../src/shared/i18n/catalog.js";
import { installedExtensions } from "../src/extensions/installed.js";

it("resolves module texts in the interface language, French as fallback", () => {
  const text = { fr: "Rapports", en: "Reports" };
  expect(localize(text, "en")).toBe("Reports");
  expect(localize(text, "es")).toBe("Rapports");
  expect(localize("Telemetry", "es")).toBe("Telemetry");
});

it("explains extension error codes in the active language", async () => {
  registerMessages({
    LOCALIZED_TEST_CODE: { fr: "Erreur de test", en: "Test error" },
  });
  expect(errorMessage(new ApiError("LOCALIZED_TEST_CODE", 409))).toBe(
    "Erreur de test",
  );
  setActiveCatalog(await loadCatalog("en"));
  try {
    expect(errorMessage(new ApiError("LOCALIZED_TEST_CODE", 409))).toBe(
      "Test error",
    );
  } finally {
    setActiveCatalog(sourceCatalog);
  }
});

it("gives every module label and message in each shipped language", () => {
  const texts: [string, LocalizedText][] = [];
  for (const extension of installedExtensions) {
    for (const entry of extension.navigation ?? [])
      texts.push([`${extension.id} navigation`, entry.label]);
    for (const entry of extension.settings ?? [])
      texts.push([`${extension.id} settings`, entry.label]);
    for (const item of extension.permissions?.items ?? []) {
      texts.push([`${extension.id} ${item.key}`, item.label]);
      if (item.hint)
        texts.push([`${extension.id} ${item.key} hint`, item.hint]);
    }
  }
  // Telemetry checks its own labels in services/extensions/telemetry/web/tests.
  expect(texts.length).toBeGreaterThanOrEqual(3);
  for (const [where, text] of texts) {
    expect(typeof text, where).toBe("object");
    for (const locale of supportedLocales)
      expect(
        (text as Record<string, string>)[locale],
        `${where} ${locale}`,
      ).toBeTruthy();
  }
});
