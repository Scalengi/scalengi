import { expect, it } from "vitest";
import { workspaceModePolicy } from "../src/shared/workspace-mode/public.js";
it("keeps the requested mode separate from server capabilities and forces readers into visualization", () => {
  const rights = {
    editable: true,
    manageable: true,
    connected: true,
    denied: false,
  };
  expect(workspaceModePolicy("edit", rights)).toMatchObject({
    mode: "edit",
    editing: true,
    canManage: true,
  });
  expect(workspaceModePolicy("view", rights)).toMatchObject({
    mode: "view",
    editing: false,
    canChooseEdit: true,
    canManage: false,
    canConsult: true,
  });
  expect(
    workspaceModePolicy("edit", { ...rights, editable: false }),
  ).toMatchObject({
    mode: "view",
    editing: false,
    canChooseEdit: false,
    canManage: false,
  });
  expect(
    workspaceModePolicy("edit", { ...rights, connected: false }),
  ).toMatchObject({ editing: false, canChooseEdit: false, canConsult: false });
  expect(
    workspaceModePolicy("edit", { ...rights, denied: true }),
  ).toMatchObject({ mode: "view", editing: false, canConsult: false });
});
