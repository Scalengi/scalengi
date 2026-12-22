// The audit log names every version decision in words, never by its raw code.
import { readdirSync, readFileSync } from "node:fs";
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
const source = (file: string) =>
  readFileSync(
    new URL(
      `../../../services/core-api/rust/modules/documents/${file}`,
      import.meta.url,
    ),
    "utf8",
  );
const versions = source("versions.rs");
const inputs = source("inputs.rs");
const draftAction = inputs.slice(
  inputs.indexOf("impl DraftAction"),
  inputs.indexOf("struct DraftInput"),
);
const transitions = new Set([
  ...[...versions.matchAll(/action: "([a-z_]+)"/g)].map((match) => match[1]),
  ...[...versions.matchAll(/\("([a-z_]+)", (?:"|s\)|\()/g)].map(
    (match) => match[1],
  ),
  // The decisions are the names of the draft action: `Self::Approve => "approve"`.
  ...[...draftAction.matchAll(/Self::\w+ => "([a-z_]+)"/g)].map(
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

// Every code the server writes literally, in a call to `audit` or `audit_detail`, or as
// the action chosen just before one (`let action = …`, `if … { "x.y" } else …`).
const rustRoot = new URL("../../../services/core-api/rust/", import.meta.url);
function rustFiles(directory: URL): URL[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? rustFiles(new URL(`${entry.name}/`, directory))
      : entry.name.endsWith(".rs") && !entry.name.includes("test")
        ? [new URL(entry.name, directory)]
        : [],
  );
}
const code = /"([a-z][a-z-]*(?:\.[a-z][a-z_-]*)+)"/g;
const written = new Set<string>();
for (const file of rustFiles(rustRoot)) {
  const source = readFileSync(file, "utf8");
  for (const call of source.matchAll(
    /audit(?:_detail)?\(\s*(?:&mut )?\w+,\s*&?\w+,\s*([^;]*?)\.await/gs,
  )) {
    const span = call[1] ?? "";
    const literal = /^"([^"]+)"/.exec(span.trim());
    if (literal) written.add(literal[1]!);
    else {
      // The action is chosen in the call or just before it: its candidates are the
      // codes of the call and of the lines before.
      const before = source.slice(
        Math.max(0, (call.index ?? 0) - 1500),
        call.index,
      );
      for (const match of (before + span).matchAll(code))
        if (
          /^(catalog|category|process|document|permission|inventory|feedback|member|role|access-role|organization|odata|audit|instance|sso|access)\./.test(
            match[1]!,
          ) &&
          !/\.(read|create|edit|manage|delete|configure|browse|settings|import|share|versions|comment|validate)$/.test(
            match[1]!,
          )
        )
          written.add(match[1]!);
    }
  }
}

describe("audit codes written by the server", () => {
  it("finds the codes of the server", () => {
    for (const action of [
      "catalog.deleted",
      "inventory.exported",
      "catalog.hierarchy.imported",
      "process.diagram.created",
      "instance.admin.granted",
    ])
      expect(written).toContain(action);
  });

  for (const locale of supportedLocales) {
    it(`${locale} words every code the server writes`, async () => {
      const catalog = await loadCatalog(locale);
      const t = (key: MessageKey, params?: MessageParams) =>
        translate(catalog, key, params);
      const unworded = [...written].filter(
        (action) => auditActionLabel(t, action) === action,
      );
      expect(unworded).toEqual([]);
    });
  }
});
