import { expect, it } from "vitest";
import { capturedImage, fileName } from "../src/features/modeling/download.js";
it("delivers native image bytes unchanged without making a network request", async () => {
  const png = capturedImage("data:image/png;base64,iVBORw0KGgo=");
  expect(png.type).toBe("image/png");
  expect([...new Uint8Array(await png.arrayBuffer())]).toEqual([
    137, 80, 78, 71, 13, 10, 26, 10,
  ]);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg"><text>Élément</text></svg>';
  expect(
    await capturedImage(
      "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg),
    ).text(),
  ).toBe(svg);
  expect(() => capturedImage("https://example.invalid/image.png")).toThrow();
  expect(() => capturedImage("data:text/html,%3Cscript%3E")).toThrow();
  expect(fileName("Schéma / commandes", "svg")).toBe("Schéma - commandes.svg");
});
it("offers each notation format only when the canvas holds its shapes", async () => {
  const { addNode, connectNodes, createDocument } =
    await import("@scalengi/modeling/core");
  const { exportOptions } = await import("../src/features/modeling/formats.js");
  const { registry } = await import("../src/features/modeling/registry.js");
  const ids = (doc: Parameters<typeof exportOptions>[0]) =>
    exportOptions(doc).map((o) => o.codec.id);
  expect(ids(createDocument())).toEqual(["json"]);
  let doc = addNode(createDocument(), registry, "flowchart:process", {
    x: 0,
    y: 0,
  });
  // JSON and the simple-shape format, no notation format.
  expect(ids(doc)).toHaveLength(2);
  expect(ids(doc)).not.toContain("bpmn");
  doc = addNode(doc, registry, "bpmn:start-event", { x: 0, y: 200 });
  doc = addNode(doc, registry, "bpmn:task", { x: 200, y: 200 });
  doc = connectNodes(doc, doc.nodes[1]!.id, doc.nodes[2]!.id);
  const options = exportOptions(doc);
  expect(options).toHaveLength(3);
  expect(options.map((o) => o.codec.id)).toContain("bpmn");
  expect(options.map((o) => o.codec.id)).not.toContain("archimate");
  // BPMN keeps its two elements and their flow; the simple shape stays out.
  const bpmn = options.find((o) => o.codec.id === "bpmn")!;
  expect(bpmn.projection.document.nodes).toHaveLength(2);
  expect(bpmn.projection.document.edges).toHaveLength(1);
  expect(bpmn.projection.excludedNodeIds).toEqual([doc.nodes[0]!.id]);
  const xml = (await bpmn.codec.encode!(bpmn.projection.document, registry))
    .value;
  expect(xml).toContain("bpmn:sequenceFlow");
  expect(xml).not.toContain("flowchart");
  // JSON still carries the whole canvas.
  expect(options[0]!.projection.excludedNodeIds).toEqual([]);
});
it("recognizes an imported file by its content, then its extension", async () => {
  const { detectCodec } = await import("../src/features/modeling/formats.js");
  const bpmn =
    '<?xml version="1.0"?><bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"/>';
  // A BPMN file saved as .xml is still BPMN.
  expect(detectCodec(bpmn, "process.xml")?.id).toBe("bpmn");
  expect(detectCodec('{"schemaVersion":1}', "export.txt")?.id).toBe("json");
  expect(
    detectCodec(
      '<model xmlns="http://www.opengroup.org/xsd/archimate/3.0/"/>',
      "a.xml",
    )?.id,
  ).toBe("archimate");
  expect(detectCodec("<mxfile></mxfile>", "a.xml")?.id).toBe("diagram-xml");
  expect(detectCodec("<unknown/>", "x.bpmn")?.id).toBe("bpmn");
  expect(detectCodec("<unknown/>", "x.txt")).toBeUndefined();
});
it("refuses a native JSON field outside the contract before it can break the export (audit M-1)", async () => {
  const {
    createDocument,
    placeLinkLabel,
    moveNodeLabel,
    addNode,
    connectNodes,
  } = await import("@scalengi/modeling/core");
  const { detectCodec, exportOptions } =
    await import("../src/features/modeling/formats.js");
  const { registry } = await import("../src/features/modeling/registry.js");
  // 15 000 nested arrays: once accepted, JSON.stringify overflowed the stack on export.
  const hostile =
    JSON.stringify(createDocument("audit")).slice(0, -1) +
    ',"extra":' +
    "[".repeat(15000) +
    "0" +
    "]".repeat(15000) +
    "}";
  const codec = detectCodec(hostile, "audit.json")!;
  expect(codec.id).toBe("json");
  await expect(codec.decode!(hostile, registry)).rejects.toMatchObject({
    code: "core.unknown-field",
  });
  // Moved texts are part of the contract: they survive an export and an import.
  let doc = addNode(createDocument("Textes"), registry, "bpmn:start-event", {
    x: 0,
    y: 0,
  });
  doc = addNode(doc, registry, "bpmn:task", { x: 200, y: 0 }, "Traiter");
  doc = connectNodes(doc, doc.nodes[0]!.id, doc.nodes[1]!.id);
  doc = moveNodeLabel(doc, doc.nodes[0]!.id, { x: 10, y: 24 });
  doc = placeLinkLabel(doc, doc.edges[0]!.id, {
    along: "end",
    beside: true,
    offset: { x: 4, y: -6 },
  });
  const json = exportOptions(doc).find((o) => o.codec.id === "json")!;
  const encoded = await json.codec.encode!(json.projection.document, registry);
  const back = (await codec.decode!(encoded.value, registry)).value;
  expect(back.nodes[0]!.labelOffset).toEqual({ x: 10, y: 24 });
  expect(back.edges[0]!.labelPosition).toEqual({
    along: "end",
    beside: true,
    offset: { x: 4, y: -6 },
  });
});
