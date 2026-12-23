// A process map kept in a spreadsheet turned into the categories and diagrams
// of a catalog. One column per level (macro-process → category, process → level 1,
// sub-process → level 2…), one row per leaf. An empty hierarchy cell repeats the value
// above it, as merged cells do in Excel. What the catalog already holds is reused by
// name at the same place, never renamed or overwritten.
import {
  maxDiagramDepth,
  maxHierarchyImportNodes,
  type CatalogDetail,
} from "@scalengi/contracts";

export const columnRoles = [
  "ignore",
  "category",
  "level1",
  "level2",
  "level3",
  "level4",
  "level5",
  "description",
  "file",
] as const;
export type ColumnRole = (typeof columnRoles)[number];

const levelOf = (role: ColumnRole) =>
  role.startsWith("level") ? Number(role.slice(5)) : 0;

/** Lower case, no accents, single spaces: the key two names are compared on. */
export function normalizeName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
/** File name without folders nor extension, compared like a diagram name. */
export function fileKey(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? value;
  return normalizeName(base.replace(/\.[^.]+$/, ""));
}

/**
 * Rows pasted from a spreadsheet (tabs) or read from a CSV file (semicolons or commas,
 * quoted cells with doubled quotes and line breaks).
 */
export function parseDelimited(text: string): string[][] {
  const source = text.replace(/^﻿/, "");
  const firstLine = source.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = firstLine.includes("\t")
    ? "\t"
    : (firstLine.match(/;/g)?.length ?? 0) >=
        (firstLine.match(/,/g)?.length ?? 0)
      ? ";"
      : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === delimiter) {
      row.push(cell.trim());
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i++;
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length) {
    row.push(cell.trim());
    rows.push(row);
  }
  while (rows.length && rows[rows.length - 1]!.every((c) => !c)) rows.pop();
  return rows;
}

/** Role of each column, guessed from its header (French, English, Spanish or German). */
export function guessRoles(header: readonly string[]): ColumnRole[] {
  const roles: ColumnRole[] = [];
  let level = 0;
  for (const raw of header) {
    const name = normalizeName(raw);
    const numbered = /(?:niveau|level|nivel|ebene|stufe|^n|^l)\s*(\d)\b/.exec(
      name,
    );
    let role: ColumnRole = "ignore";
    // « Schéma » names a level; only a file column holds a file.
    if (/fichier|file|archivo|datei|bpmn/.test(name)) role = "file";
    else if (
      /description|descripcion|beschreibung|kommentar|commentaire|detail/.test(
        name,
      )
    )
      role = "description";
    else if (/ma[ck]ro|[ck]ategor|domaine|domain|bereich|famille/.test(name))
      role = "category";
    else if (numbered && Number(numbered[1]) >= 1 && Number(numbered[1]) <= 5)
      role = `level${Number(numbered[1])}` as ColumnRole;
    else if (
      /sous|sub|teilpro|unter(?:pro|diag|schema)|a[ck]tivit|tatigkeit|aufgabe|schritt|tache|task|etape|step/.test(
        name,
      )
    )
      role = `level${Math.min(Math.max(level, 1) + 1, 5)}` as ColumnRole;
    else if (/process|proceso|processus|prozess|schema|diagram/.test(name))
      role = `level${Math.min(level + 1, 5)}` as ColumnRole;
    if (levelOf(role)) level = levelOf(role);
    roles.push(role);
  }
  // Without any recognised header, the columns are read as the hierarchy, in order.
  if (!roles.some((r) => r !== "ignore"))
    return header.map((_, i) =>
      i === 0 ? "category" : i <= 5 ? (`level${i}` as ColumnRole) : "ignore",
    );
  return roles;
}

export type PlanCategory = { name: string; existingId: string | null };
export type PlanNode = {
  name: string;
  description: string;
  depth: number;
  parent: number | null;
  category: number | null;
  existingId: string | null;
  /** File named in the sheet for this diagram, if any. */
  file: string | null;
  /** First spreadsheet row (1-based) that names this diagram. */
  row: number;
};
export type PlanIssue =
  | { kind: "missingParent"; row: number }
  | { kind: "nameTooLong"; row: number }
  | { kind: "tooMany"; row: number };
export type Plan = {
  categories: PlanCategory[];
  nodes: PlanNode[];
  issues: PlanIssue[];
  /** Spreadsheet rows read as data (header excluded, empty rows skipped). */
  rows: number;
};

/**
 * The hierarchy described by the rows, matched against the open catalog. Nodes come
 * in creation order: a parent always before its children.
 */
export function buildPlan(
  rows: readonly (readonly string[])[],
  roles: readonly ColumnRole[],
  detail: Pick<CatalogDetail, "categories" | "processes"> | null,
  header = true,
): Plan {
  const categories: PlanCategory[] = [];
  const nodes: PlanNode[] = [];
  const issues: PlanIssue[] = [];
  const categoryColumn = roles.indexOf("category");
  const levels = roles
    .map((role, column) => ({ level: levelOf(role), column }))
    .filter((l) => l.level > 0)
    .sort((a, b) => a.level - b.level)
    .slice(0, maxDiagramDepth);
  const descriptionColumn = roles.indexOf("description");
  const fileColumn = roles.indexOf("file");
  const categoryIndex = new Map<string, number>();
  const nodeIndex = new Map<string, number>();
  const existingCategories = new Map(
    (detail?.categories ?? []).map((c) => [normalizeName(c.name), c.id]),
  );
  const existingDiagrams = new Map<string, string>();
  for (const p of detail?.processes ?? [])
    existingDiagrams.set(
      `${p.parentId ?? `category:${p.categoryId ?? ""}`}/${normalizeName(p.name)}`,
      p.id,
    );
  // Values of the previous row, repeated where a cell is empty.
  let path: string[] = [];
  let read = 0;
  rows.forEach((cells, index) => {
    if (header && index === 0) return;
    const row = index + 1;
    const cell = (column: number) =>
      column >= 0 ? (cells[column] ?? "").trim() : "";
    const columns = [categoryColumn, ...levels.map((l) => l.column)];
    const values = columns.map(cell);
    const deepest = values.reduce((last, v, i) => (v ? i : last), -1);
    if (deepest < 0) return;
    read++;
    const next: string[] = [];
    // A new value at one level starts a new branch: nothing below it is repeated.
    let branched = false;
    for (let i = 0; i <= deepest; i++) {
      if (values[i]) {
        if (values[i] !== path[i]) branched = true;
        next.push(values[i]!);
      } else next.push(branched ? "" : (path[i] ?? ""));
    }
    path = next;
    if (next.some((v) => v.length > 120)) {
      issues.push({ kind: "nameTooLong", row });
      return;
    }
    // Category first (optional), then each level: none may be missing above a value.
    let category: number | null = null;
    if (categoryColumn >= 0 && next[0]) {
      const key = normalizeName(next[0]);
      if (!categoryIndex.has(key)) {
        categoryIndex.set(key, categories.length);
        categories.push({
          name: next[0],
          existingId: existingCategories.get(key) ?? null,
        });
      }
      category = categoryIndex.get(key)!;
    }
    const names = next.slice(1);
    if (names.length && names.slice(0, -1).some((n) => !n)) {
      issues.push({ kind: "missingParent", row });
      return;
    }
    let parent: number | null = null;
    let key = `category:${category ?? ""}`;
    let existingParent: string | null =
      category === null ? "" : (categories[category]!.existingId ?? null);
    for (const [depth, name] of names.entries()) {
      key += `/${normalizeName(name)}`;
      let at = nodeIndex.get(key);
      if (at === undefined) {
        if (nodes.length >= maxHierarchyImportNodes) {
          issues.push({ kind: "tooMany", row });
          return;
        }
        // Existing diagrams sit under an existing parent (or category) only.
        const place =
          depth === 0
            ? existingParent === null
              ? null
              : `category:${existingParent}`
            : existingParent;
        const existingId =
          place === null
            ? null
            : (existingDiagrams.get(`${place}/${normalizeName(name)}`) ?? null);
        at = nodes.length;
        nodeIndex.set(key, at);
        nodes.push({
          name,
          description: "",
          depth: depth + 1,
          parent,
          category: depth === 0 ? category : null,
          existingId,
          file: null,
          row,
        });
      }
      parent = at;
      existingParent = nodes[at]!.existingId;
    }
    if (parent !== null) {
      const node = nodes[parent]!;
      const description = cell(descriptionColumn);
      if (description && !node.description)
        node.description = description.slice(0, 4000);
      const file = cell(fileColumn);
      if (file && !node.file) node.file = file;
    }
  });
  return { categories, nodes, issues, rows: read };
}

/**
 * Which dropped file goes to which new diagram: the one named in the file column,
 * otherwise a file named like the diagram itself (the deepest wins).
 */
export function matchFiles(
  plan: Plan,
  fileNames: readonly string[],
): {
  byNode: Map<number, string>;
  unmatched: string[];
  /** Files named in the sheet but not dropped. */
  missing: string[];
  /** Files that would land on a diagram that already exists, hence ignored. */
  onExisting: string[];
} {
  const byKey = new Map<string, string>();
  for (const name of fileNames) byKey.set(fileKey(name), name);
  const used = new Set<string>();
  const byNode = new Map<number, string>();
  const missing: string[] = [];
  const onExisting: string[] = [];
  plan.nodes.forEach((node, index) => {
    if (!node.file) return;
    const file = byKey.get(fileKey(node.file));
    if (!file) missing.push(node.file);
    else if (node.existingId) onExisting.push(file);
    else {
      byNode.set(index, file);
      used.add(file);
    }
  });
  const order = plan.nodes
    .map((node, index) => ({ node, index }))
    .sort((a, b) => b.node.depth - a.node.depth);
  for (const { node, index } of order) {
    if (byNode.has(index) || node.file) continue;
    const file = byKey.get(fileKey(node.name));
    if (!file || used.has(file)) continue;
    if (node.existingId) {
      if (!onExisting.includes(file)) onExisting.push(file);
      continue;
    }
    byNode.set(index, file);
    used.add(file);
  }
  return {
    byNode,
    unmatched: fileNames.filter(
      (name) => !used.has(name) && !onExisting.includes(name),
    ),
    missing,
    onExisting,
  };
}

/** The import request: a macro-process without any process still gets its category. */
export function requestBody(
  plan: Plan,
  documents: ReadonlyMap<number, unknown>,
  requestId: string,
) {
  return {
    requestId,
    categories: plan.categories,
    nodes: plan.nodes.map((n, index) => ({
      name: n.name,
      description: n.description,
      category: n.category,
      parent: n.parent,
      existingId: n.existingId,
      ...(documents.has(index) ? { document: documents.get(index) } : {}),
    })),
  };
}

/** Counts shown before the import is confirmed. */
export function summary(plan: Plan, documents: number) {
  return {
    categories: plan.categories.filter((c) => !c.existingId).length,
    diagrams: plan.nodes.filter((n) => !n.existingId).length,
    existing: plan.nodes.filter((n) => n.existingId).length,
    documents,
  };
}
