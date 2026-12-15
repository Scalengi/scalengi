// The audit log names every version decision in words, never by its raw code.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { supportedLocales } from "@scalengi/contracts";
import { auditActionLabel } from "../src/features/settings/AuditSettings.js";
import {
  loadCatalog,
  translate,
  type MessageKey,
  type MessageParams,
} from "../src/shared/i18n/catalog.js";

// The server writes `process.version.<action>` for each transition it accepts.
const versions = readFileSync(
  new URL(
    "../../../services/core-api/rust/modules/documents/versions.rs",
    import.meta.url,
  ),
  "utf8",
);
const transitions = new Set([
  ...[...versions.matchAll(/action: "([a-z_]+)"/g)].map((match) => match[1]),
  ...[...versions.matchAll(/\("([a-z_]+)", (?:"|s\)|\()/g)].map(
    (match) => match[1],
  ),
  // The decisions are the arms of the draft action: `"withdraw" | "approve" | "reject" =>`.
  ...[...versions.matchAll(/"([a-z_]+)"(?= \||\s*=>)/g)].map(
    (match) => match[1],
  ),
  "stage_approved",
  "restored",
]);

describe("audit action labels", () => {
  it("finds the version transitions of the server", () => {
    for (const action of ["submit", "approve", "reject", "withdraw", "publish"])
      expect(transitions).toContain(action);
  });

  for (const locale of supportedLocales) {
    it(`${locale} labels every version transition`, async () => {
      const catalog = await loadCatalog(locale);
      const t = (key: MessageKey, params?: MessageParams) =>
        translate(catalog, key, params);
      for (const action of transitions) {
        const code = `process.version.${action}`;
        expect(auditActionLabel(t, code), code).not.toBe(code);
      }
    });
  }
});
