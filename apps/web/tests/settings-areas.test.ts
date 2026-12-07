// Tool settings and administration are two areas; old links still open.
import { describe, expect, it } from "vitest";
import {
  adminSectionVisible,
  canAdminister,
  movedSettingsLink,
} from "../src/shared/settings-areas.js";

const holding =
  (...held: string[]) =>
  (permission: string) =>
    held.includes(permission);

describe("settings areas", () => {
  it("sends the former settings sections to their new place", () => {
    expect(movedSettingsLink("#settings/members")).toBe("#admin/members");
    expect(movedSettingsLink("#settings/roles")).toBe("#admin/access-roles");
    expect(movedSettingsLink("#settings/audit")).toBe("#admin/audit");
    expect(movedSettingsLink("#settings/authentication")).toBe(
      "#admin/authentication",
    );
    expect(movedSettingsLink("#settings/guidance")).toBe("#settings/modeling");
    expect(movedSettingsLink("#settings/bpmn")).toBe("#settings/modeling");
  });

  it("keeps the links that are still valid", () => {
    expect(movedSettingsLink("#settings/odata")).toBeNull();
    expect(movedSettingsLink("#settings/catalogs/abc")).toBeNull();
    expect(movedSettingsLink("#admin/members")).toBeNull();
    expect(movedSettingsLink("#home")).toBeNull();
  });

  it("shows each administration tab to the role holding its permission", () => {
    const auditor = holding("audit.read");
    expect(adminSectionVisible("audit", auditor, false)).toBe(true);
    expect(adminSectionVisible("members", auditor, false)).toBe(false);
    expect(adminSectionVisible("access-roles", auditor, false)).toBe(false);
    // Business functions have their own permission.
    expect(
      adminSectionVisible("functions", holding("functions.manage"), false),
    ).toBe(true);
    expect(
      adminSectionVisible("functions", holding("roles.manage"), false),
    ).toBe(false);
    expect(adminSectionVisible("authentication", auditor, false)).toBe(false);
    expect(adminSectionVisible("authentication", holding(), true)).toBe(true);
  });

  it("offers the administration entry only with an administration permission", () => {
    expect(canAdminister(holding())).toBe(false);
    expect(canAdminister(holding("process.read", "org.settings"))).toBe(false);
    expect(canAdminister(holding("members.manage"))).toBe(true);
    expect(canAdminister(holding(), true)).toBe(true);
  });
});
