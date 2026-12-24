// The security log names every code the identity service can write, in every language.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { securityFamilies, supportedLocales } from "@scalengi/contracts";
import {
  securityActionLabel,
  securityFieldLabel,
  securityReasonLabel,
} from "../src/features/settings/SecuritySettings.js";
import {
  loadCatalog,
  translate,
  type MessageKey,
  type MessageParams,
} from "../src/shared/i18n/catalog.js";

const folder = new URL("../../../services/identity-api/rust/", import.meta.url);
const sources = readdirSync(folder)
  .filter((name) => name.endsWith(".rs") && !name.endsWith("_tests.rs"))
  .map((name) => readFileSync(new URL(name, folder), "utf8"))
  .join("\n");
const found = (pattern: RegExp) =>
  new Set([...sources.matchAll(pattern)].map((match) => match[1] ?? ""));
const actions = found(
  new RegExp(`"((?:${securityFamilies.join("|")})\\.[a-z_]+)"`, "g"),
);
const reasons = new Set([
  ...found(/refused\(\s*"[a-z_.]+",\s*"([a-z_]+)"/g),
  ...found(/"(oidc_[a-z_]+)"/g),
  "unknown_account",
  "wrong_password",
  "sso_only",
  "inactive_account",
  "locked_account",
  "account_changed",
  "wrong_code",
  "codes_locked",
  "codes_unavailable",
  "too_many_wrong_codes",
]);
const settings = /pub struct OidcSettings \{([^}]+)\}/.exec(sources)?.[1] ?? "";
const fields = new Set([
  ...found(/\.detail\(\s*"([A-Za-z]+)"/g),
  ...found(/\.change\(\s*"([A-Za-z]+)"/g),
  ...[...settings.matchAll(/pub ([a-z_]+):/g)].map((match) =>
    (match[1] ?? "").replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    ),
  ),
  ...["search", "family", "outcome", "from", "to"],
]);
// Written by the unit tests of journal.rs only.
for (const key of ["long", "domains", "object"]) fields.delete(key);

describe("security log labels", () => {
  it("finds the codes of the identity service", () => {
    expect(actions).toContain("signin.failed");
    expect(actions).toContain("journal.retention_updated");
    expect(reasons).toContain("password_sign_in_disabled");
    expect(fields).toContain("jitProvisioning");
    expect(fields).toContain("passwordReset");
  });

  for (const locale of supportedLocales) {
    it(`${locale} labels every action, reason and detail`, async () => {
      const catalog = await loadCatalog(locale);
      const t = (key: MessageKey, params?: MessageParams) =>
        translate(catalog, key, params);
      for (const code of actions)
        expect(securityActionLabel(t, code), code).not.toBe(code);
      for (const code of reasons)
        expect(securityReasonLabel(t, code), code).not.toBe(code);
      for (const key of fields)
        expect(securityFieldLabel(t, key), key).not.toBe(key);
    });
  }
});
