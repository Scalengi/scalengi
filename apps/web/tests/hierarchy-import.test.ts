import { expect, it } from "vitest";
import { hierarchyImportInputSchema } from "@scalengi/contracts";
import {
  buildPlan,
  guessRoles,
  matchFiles,
  parseDelimited,
  requestBody,
  summary,
} from "../src/shared/hierarchy-import.js";
import { readWorkbook } from "../src/shared/xlsx.js";

// A process map kept in Excel, imported as categories and diagrams.
const sheet = [
  ["Macro-processus", "Processus", "Sous-processus", "Fichier BPMN"],
  ["Réaliser", "Vendre", "Traiter la commande", "commande.bpmn"],
  ["", "", "Livrer", ""],
  ["", "Produire", "Planifier", ""],
  ["Supporter", "Recruter", "", ""],
  ["", "", "", ""],
  ["Piloter", "", "", ""],
];

it("reads pasted cells, CSV with quotes and semicolons", () => {
  expect(parseDelimited("A\tB\r\n1\t2\n")).toEqual([
    ["A", "B"],
    ["1", "2"],
  ]);
  expect(
    parseDelimited(
      '﻿Nom;Description\n"Vendre";"Du devis; à la ""facture""\nsuite"',
    ),
  ).toEqual([
    ["Nom", "Description"],
    ["Vendre", 'Du devis; à la "facture"\nsuite'],
  ]);
  expect(parseDelimited("a,b\n1,2")).toEqual([
    ["a", "b"],
    ["1", "2"],
  ]);
});

it("guesses the role of each column from its header", () => {
  expect(guessRoles(sheet[0]!)).toEqual([
    "category",
    "level1",
    "level2",
    "file",
  ]);
  expect(
    guessRoles(["Domaine", "Niveau 1", "Niveau 2", "Niveau 3", "Commentaire"]),
  ).toEqual(["category", "level1", "level2", "level3", "description"]);
  expect(guessRoles(["Process", "Sub-process", "Description"])).toEqual([
    "level1",
    "level2",
    "description",
  ]);
  // The example of the German interface, and its other words.
  expect(
    guessRoles(["Makroprozess", "Prozess", "Teilprozess", "BPMN-Datei"]),
  ).toEqual(["category", "level1", "level2", "file"]);
  expect(
    guessRoles(["Kategorie", "Ebene 1", "Ebene 2", "Beschreibung"]),
  ).toEqual(["category", "level1", "level2", "description"]);
  expect(guessRoles(["Prozess", "Aktivität", "Aufgabe"])).toEqual([
    "level1",
    "level2",
    "level3",
  ]);
  // The interface's own words name levels, not a file column.
  expect(
    guessRoles(["Catégorie", "Schéma", "Sous-schéma", "Fichier du schéma"]),
  ).toEqual(["category", "level1", "level2", "file"]);
  // No recognised header: the columns are the hierarchy, in order.
  expect(guessRoles(["A", "B", "C"])).toEqual(["category", "level1", "level2"]);
});

it("repeats empty hierarchy cells, merges duplicates and keeps parents first", () => {
  const plan = buildPlan(sheet, guessRoles(sheet[0]!), null);
  expect(plan.categories.map((c) => c.name)).toEqual([
    "Réaliser",
    "Supporter",
    "Piloter",
  ]);
  expect(
    plan.nodes.map((n) => [n.name, n.depth, n.parent, n.category]),
  ).toEqual([
    ["Vendre", 1, null, 0],
    ["Traiter la commande", 2, 0, null],
    ["Livrer", 2, 0, null],
    ["Produire", 1, null, 0],
    ["Planifier", 2, 3, null],
    ["Recruter", 1, null, 1],
  ]);
  expect(plan.nodes[1]!.file).toBe("commande.bpmn");
  expect(plan.rows).toBe(5);
  expect(plan.issues).toEqual([]);
  const body = requestBody(
    plan,
    new Map([[1, { nodes: [] }]]),
    crypto.randomUUID(),
  );
  expect(hierarchyImportInputSchema.safeParse(body).success).toBe(true);
  expect(summary(plan, 1)).toEqual({
    categories: 3,
    diagrams: 6,
    existing: 0,
    documents: 1,
  });
});

it("does not repeat a value below a new branch, and flags a missing level", () => {
  const plan = buildPlan(
    [
      ["Macro", "Processus", "Sous-processus"],
      ["Réaliser", "Vendre", "Livrer"],
      ["Supporter", "", "Payer"],
    ],
    ["category", "level1", "level2"],
    null,
  );
  // "Vendre" belongs to "Réaliser": it is not repeated under "Supporter".
  expect(plan.issues).toEqual([{ kind: "missingParent", row: 3 }]);
  expect(plan.nodes.map((n) => n.name)).toEqual(["Vendre", "Livrer"]);
});

it("reuses categories and diagrams the catalog already holds, by name at the same place", () => {
  const detail = {
    categories: [
      {
        id: "c1",
        name: "realiser",
        description: "",
        processCount: 1,
        position: 0,
      },
    ],
    processes: [
      { id: "p1", name: "Vendre", parentId: null, categoryId: "c1" },
      { id: "p2", name: "Livrer", parentId: "p1", categoryId: "c1" },
      { id: "p3", name: "Recruter", parentId: null, categoryId: null },
    ],
  } as unknown as Parameters<typeof buildPlan>[2];
  const plan = buildPlan(sheet, guessRoles(sheet[0]!), detail);
  expect(plan.categories[0]!.existingId).toBe("c1");
  expect(plan.nodes.find((n) => n.name === "Vendre")!.existingId).toBe("p1");
  expect(plan.nodes.find((n) => n.name === "Livrer")!.existingId).toBe("p2");
  expect(
    plan.nodes.find((n) => n.name === "Traiter la commande")!.existingId,
  ).toBeNull();
  // Same name, other place: a new diagram.
  expect(plan.nodes.find((n) => n.name === "Recruter")!.existingId).toBeNull();
  expect(summary(plan, 0)).toMatchObject({
    categories: 2,
    diagrams: 4,
    existing: 2,
  });
});

it("matches dropped files by the file column, then by diagram name", () => {
  const plan = buildPlan(sheet, guessRoles(sheet[0]!), null);
  const result = matchFiles(plan, [
    "Commande.BPMN",
    "planifier.xml",
    "autre.bpmn",
  ]);
  expect([...result.byNode]).toEqual([
    [1, "Commande.BPMN"],
    [4, "planifier.xml"],
  ]);
  expect(result.unmatched).toEqual(["autre.bpmn"]);
  expect(matchFiles(plan, []).missing).toEqual(["commande.bpmn"]);
});

// A minimal .xlsx: a stored part and a deflated one, as spreadsheets write them.
async function zip(files: Record<string, string>, deflate: string[]) {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = encoder.encode(content);
    const data = deflate.includes(name)
      ? new Uint8Array(
          await new Response(
            new Blob([raw])
              .stream()
              .pipeThrough(new CompressionStream("deflate-raw")),
          ).arrayBuffer(),
        )
      : raw;
    const method = deflate.includes(name) ? 8 : 0;
    const nameBytes = encoder.encode(name);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const entry = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(entry.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    entry.set(nameBytes, 46);
    locals.push(local);
    central.push(entry);
    offset += local.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, size, true);
  ev.setUint32(16, offset, true);
  return new Blob([...locals, ...central, end] as BlobPart[]);
}

it("reads the first sheet of a workbook: shared, inline and numeric cells", async () => {
  const file = await zip(
    {
      "xl/workbook.xml":
        '<workbook xmlns:r="r"><sheets><sheet name="Carte" sheetId="1" r:id="rId3"/><sheet name="Autre" r:id="rId1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId3" Target="worksheets/sheet2.xml"/></Relationships>',
      "xl/sharedStrings.xml":
        "<sst><si><t>Macro</t></si><si><r><t>Pro</t></r><r><t>cessus</t></r></si><si><t>R&amp;D &#233;tudes</t></si></sst>",
      "xl/worksheets/sheet1.xml":
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Mauvaise feuille</t></is></c></row></sheetData></worksheet>',
      "xl/worksheets/sheet2.xml":
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row r="3"><c r="A3" t="s"><v>2</v></c><c r="C3" t="inlineStr"><is><t> Essais </t></is></c><c r="D3"><v>42</v></c></row></sheetData></worksheet>',
    },
    ["xl/worksheets/sheet2.xml", "xl/sharedStrings.xml"],
  );
  expect(await readWorkbook(file)).toEqual([
    ["Macro", "Processus"],
    [],
    ["R&D études", "", "Essais", "42"],
  ]);
  await expect(readWorkbook(new Blob(["pas un classeur"]))).rejects.toThrow();
});
