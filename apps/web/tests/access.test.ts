import { expect, it } from "vitest";
import {
  accessOf,
  administrationPermissions,
  canAnyWith,
  canWith,
  toolSettingsPermissions,
} from "../src/shared/access.js";

it("lets the administrator do everything and others only what their role holds", () => {
  const admin = accessOf({ role: "admin", permissions: [] });
  expect(canWith(admin, "process.export")).toBe(true);
  expect(canWith(admin, "data.keys")).toBe(true);
  const viewer = accessOf({
    role: "member",
    permissions: ["process.read", "process.export"],
  });
  expect(canWith(viewer, "process.export")).toBe(true);
  expect(canWith(viewer, "process.edit")).toBe(false);
});

it("grants nothing without an organization or reported permissions", () => {
  expect(canWith(accessOf(undefined), "process.read")).toBe(false);
  expect(
    canWith(accessOf({ role: "member", permissions: null }), "process.read"),
  ).toBe(false);
  expect(
    canWith(accessOf({ role: "owner", permissions: null }), "org.settings"),
  ).toBe(true);
});

it("opens a settings group when the role holds one of its permissions", () => {
  const auditor = accessOf({ role: "member", permissions: ["audit.read"] });
  expect(canWith(auditor, "audit.read")).toBe(true);
  expect(canWith(auditor, "members.manage")).toBe(false);
  expect(canAnyWith(auditor, administrationPermissions)).toBe(true);
  expect(canAnyWith(auditor, toolSettingsPermissions)).toBe(false);
  const admin = accessOf({ role: "owner", permissions: [] });
  expect(canAnyWith(admin, toolSettingsPermissions)).toBe(true);
  expect(canAnyWith(auditor, [])).toBe(false);
});
