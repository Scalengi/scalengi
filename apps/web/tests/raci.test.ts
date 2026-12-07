import { expect, it } from "vitest";
import type { DiagramNode, DiagramDocument } from "@scalengi/modeling/core";
import type { ResponsibilityItem } from "@scalengi/contracts";
import {
  raciIndex,
  raciRows,
  raciCells,
  raciCsv,
} from "../src/features/modeling/raci.js";
import { registry } from "../src/features/modeling/registry.js";
import {
  loadCatalog,
  setActiveCatalog,
  sourceCatalog,
} from "../src/shared/i18n/catalog.js";
const node = (
  id: string,
  shapeId = "bpmn:task",
  parentId?: string,
): DiagramNode => ({
  id,
  label: id,
  shapeId,
  ...(parentId ? { parentId } : {}),
  position: { x: 0, y: 0 },
  size: { width: 100, height: 60 },
  properties: {},
});
const item = (
  elementId: string,
  type: ResponsibilityItem["type"] = "executor",
  subjectId = "u",
): ResponsibilityItem => ({
  elementId,
  type,
  subjectType: "user",
  subjectId,
  label: "Équipe",
  inheritedFrom: null,
});
const document = (nodes: DiagramNode[]): DiagramDocument => ({
  schemaVersion: 1,
  id: "process",
  title: "Test",
  nodes,
  edges: [],
});
it("keeps native IDs and deduplicates nearest inheritance per responsibility, with a bounded cycle-safe walk", () => {
  const doc = document([
    node("pool", "bpmn:pool"),
    node("lane", "bpmn:lane", "pool"),
    node("bpmn:task_1", "bpmn:task", "lane"),
  ]);
  const index = raciIndex(doc, [
    item("pool"),
    item("lane"),
    item("bpmn:task_1"),
    item("pool", "supervisor"),
  ]);
  const cells = raciCells(doc.nodes[2]!, index).cells;
  expect(cells.executor).toHaveLength(1);
  expect(cells.executor[0]?.inheritedFrom).toBeNull();
  expect(cells.supervisor[0]?.inheritedFrom).toBe("pool");
  expect(raciRows(index, registry, "pool").map((n) => n.id)).toEqual([
    "bpmn:task_1",
  ]);
  doc.nodes[0]!.parentId = "lane";
  expect(raciCells(doc.nodes[2]!, index).cells.supervisor).toHaveLength(1);
  const bounded = raciIndex(
    doc,
    Array.from({ length: 513 }, (_, i) => item("pool", "viewer", String(i))),
  );
  expect(raciCells(doc.nodes[2]!, bounded).cells.viewer).toHaveLength(512);
  expect(raciCells(doc.nodes[2]!, bounded).truncated).toBe(true);
});
it("exports actor columns and multiple RACI letters as escaped text, including inherited assignments", () => {
  const doc = document([
    node("pool", "bpmn:pool"),
    { ...node("task", "bpmn:task", "pool"), label: '=SUM(1;2)"' },
  ]);
  const index = raciIndex(doc, [
    { ...item("pool"), label: "+Équipe" },
    { ...item("task", "supervisor"), label: "+Équipe" },
  ]);
  const csv = raciCsv(raciRows(index, registry, null), index);
  expect(csv).toContain('"\'+Équipe (Utilisateur)"');
  expect(csv).toContain('"\'=SUM(1;2)""";"R, A"');
  expect(csv.startsWith("\uFEFF")).toBe(true);
});
it("includes assigned non-process shapes while excluding unassigned notes and containers", () => {
  const doc = document([
    node("note", "core:note"),
    node("assigned", "core:note"),
    node("pool", "bpmn:pool"),
    node("task"),
  ]);
  expect(
    raciRows(raciIndex(doc, [item("assigned")]), registry, null).map(
      (n) => n.id,
    ),
  ).toEqual(["assigned", "task"]);
});

it("bounds the actor-by-element CSV before creating a large spreadsheet", () => {
  const nodes = Array.from({ length: 1000 }, (_, i) => node(String(i)));
  const index = raciIndex(
    document(nodes),
    Array.from({ length: 501 }, (_, i) =>
      item(String(i), "executor", String(i)),
    ),
  );
  expect(() => raciCsv(nodes, index)).toThrow("CSV trop volumineux");
});

it("writes the CSV header and limits in the interface language (ADR 0033)", async () => {
  const doc = document([node("task", "bpmn:task")]);
  const index = raciIndex(doc, [item("task")]);
  setActiveCatalog(await loadCatalog("en"));
  try {
    const header = raciCsv(raciRows(index, registry, null), index)
      .replace(/^﻿/, "")
      .split(/\r?\n/)[0];
    expect(header).toMatch(/^"Element";.*\(User\)"$/);
    const many = Array.from({ length: 1000 }, (_, i) => node(String(i)));
    const large = raciIndex(
      document(many),
      Array.from({ length: 501 }, (_, i) =>
        item(String(i), "executor", String(i)),
      ),
    );
    expect(() => raciCsv(many, large)).toThrow("CSV too large");
  } finally {
    setActiveCatalog(sourceCatalog);
  }
});
