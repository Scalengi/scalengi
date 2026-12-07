import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { checkImport, imports } from "../../scripts/check-architecture.mjs";
const boundary = {
  path: "packages/pure-example",
  pure: true,
  allowedWorkspaces: ["@scalengi/contracts"],
};
const file = resolve("packages/pure-example/src/public.ts");
test("parses static, dynamic and re-export imports without matching comments", () => {
  assert.deepEqual(
    imports(
      '// import "ignore"\n import type { A } from "@scalengi/contracts"; export { B } from "./internal.js"; import(variable);',
    ),
    ["@scalengi/contracts", "./internal.js", null],
  );
});
test("rejects private exports, sibling paths and pure runtime imports", () => {
  assert.ok(checkImport("@scalengi/contracts/private", file, boundary));
  assert.ok(checkImport("../../contracts/src/public.js", file, boundary));
  assert.ok(checkImport("node:fs", file, boundary));
  assert.ok(checkImport("fastify", file, boundary));
  assert.ok(checkImport(null, file, boundary));
  assert.equal(checkImport("@scalengi/contracts", file, boundary), null);
});
const web = {
  path: "apps/web",
  allowedWorkspaces: ["@scalengi/contracts", "@scalengi/contracts/extensions"],
  allowedExternal: ["react", "@example/extension-ui"],
  editions: {
    extensionFeatures: ["cases", "feedback"],
    extensionPackages: ["@example/extension-ui"],
    extensionContracts: ["@scalengi/contracts/extensions"],
    composition: ["src/extensions/installed.ts"],
    entries: ["extension", "modeling"],
  },
};
const editor = resolve("apps/web/src/features/modeling/Editor.tsx");
const shell = resolve("apps/web/src/shared/AppShell.tsx");
const cases = resolve("apps/web/src/features/cases/Bindings.tsx");
const composition = resolve("apps/web/src/extensions/installed.ts");
test("keeps the open core free of extension imports (ADR 0030)", () => {
  assert.ok(checkImport("../cases/public.js", editor, web));
  assert.ok(checkImport("../features/cases/public.js", shell, web));
  assert.ok(checkImport("@example/extension-ui/client", editor, web));
  assert.ok(checkImport("@scalengi/contracts/extensions", editor, web));
  assert.ok(checkImport("../../extensions/installed.js", editor, web));
  assert.equal(checkImport("../../extensions/public.js", editor, web), null);
  assert.equal(checkImport("@scalengi/contracts", editor, web), null);
});
test("restricts extension entries to the composition files", () => {
  assert.equal(
    checkImport("../features/cases/extension.js", composition, web),
    null,
  );
  assert.ok(checkImport("../features/cases/public.js", composition, web));
  assert.ok(checkImport("../feedback/modeling.js", cases, web));
  assert.equal(checkImport("@example/extension-ui/client", cases, web), null);
  assert.equal(checkImport("@scalengi/contracts/extensions", cases, web), null);
  assert.equal(checkImport("../feedback/public.js", cases, web), null);
});
