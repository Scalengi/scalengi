// Export formats follow the libraries on the canvas; BPMN exports its part of a mixed
// canvas and reads back; a BPMN file written by another modeler imports without adaptations;
// a file imported into an open canvas lands beside it or replaces its content.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { readFile, writeFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { chromium } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
import {
  addNode,
  addPartition,
  bpmnCodec,
  connectNodes,
  createDocument,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";
const registry = createRegistryFromLibraries(bundledLibraries);
assert(process.env.TEST_DATABASE_URL, "Disposable PostgreSQL required");
const database = createDatabase(process.env.TEST_DATABASE_URL);
const actor = {
  user: {
    id: randomUUID(),
    email: `export-${randomUUID()}@scalengi.invalid`,
    displayName: "Recette export",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8195";
const identity = {
  async ready() {},
  async session(cookie) {
    if (cookie !== `scalengi_session=${actor.user.id}`)
      throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return actor;
  },
  async relay() {
    throw new Error("Test-only identity");
  },
};
const app = await createApp(
  {
    WEB_ROOT: resolve(process.env.SCALENGI_BROWSER_WEB_ROOT ?? "apps/web/dist"),
  },
  { database, origin, identity },
);
const temp = await mkdtemp(join(tmpdir(), "scalengi-export-"));
let organization, browser;
async function request(path, method = "GET", payload) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${actor.user.id}`,
      origin,
      "x-csrf-token": actor.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload ? { payload } : {}),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
async function seed(catalog, name, build) {
  const processId = (
    await request(`/catalogs/${catalog}/processes`, "POST", { name })
  ).id;
  const initial = await request(`/processes/${processId}/document`);
  const document = build(initial.document);
  const transaction = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: 0,
  });
  const session = (
    await request(`/processes/${processId}/document/live/sessions`, "POST", {})
  ).sessionId;
  const live = await request(
    `/processes/${processId}/document/live/${session}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(transaction),
    },
  );
  await request(`/processes/${processId}/document/transactions`, "POST", {
    transaction,
    sessionId: session,
    locks: live.locks
      .filter((l) => l.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${processId}/document/live/${session}`, "DELETE");
  return processId;
}
async function openExport(page, processId) {
  await mkdir("reports/screenshots/export", { recursive: true });
  await page.goto(`${origin}/#modeling/${processId}?mode=edit`);
  await page.locator(".react-flow__node").last().waitFor();
  await page
    .getByRole("toolbar", { name: "Actions du schéma", exact: true })
    .getByRole("button", { name: "Exporter", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await dialog.getByText("Autres formats", { exact: true }).click();
  return dialog;
}
const formats = async (dialog) => {
  const select = dialog.getByRole("combobox", { name: "Format d’export" });
  await select.waitFor();
  return select
    .locator("option")
    .evaluateAll((options) => options.map((o) => o.value));
};
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      metamodel: "empty",
      name: "Recette export par bibliothèque",
    })
  ).id;
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Formats",
      libraryKeys: ["diagram", "bpmn", "archimate"],
    })
  ).id;
  const mixed = await seed(catalog, "Canevas mixte", (doc) => {
    doc = addNode(doc, registry, "bpmn:start-event", { x: 0, y: 0 });
    doc = addNode(
      doc,
      registry,
      "bpmn:task",
      { x: 200, y: -20 },
      "Traiter la demande",
    );
    doc = connectNodes(doc, doc.nodes[0].id, doc.nodes[1].id);
    doc = addNode(doc, registry, "archimate:role", { x: 0, y: 240 }, "Client");
    doc = addNode(
      doc,
      registry,
      "flowchart:process",
      { x: 300, y: 240 },
      "Note libre",
    );
    return doc;
  });
  const simple = await seed(catalog, "Formes simples", (doc) =>
    addNode(doc, registry, "flowchart:process", { x: 0, y: 0 }, "Étape"),
  );
  await app.listen({ host: "127.0.0.1", port: 8195 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: actor.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  let page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // A canvas without BPMN shapes does not offer BPMN.
  let dialog = await openExport(page, simple);
  let offered = await formats(dialog);
  assert.deepEqual(
    offered.filter((v) =>
      ["json", "bpmn", "archimate", "png", "svg"].includes(v),
    ),
    ["json", "png", "svg"],
  );
  assert.equal(offered.length, 4);
  await page.keyboard.press("Escape");

  // A mixed canvas offers every notation it holds; BPMN announces what it leaves out.
  dialog = await openExport(page, mixed);
  offered = await formats(dialog);
  assert.deepEqual(
    offered.filter((v) =>
      ["json", "bpmn", "archimate", "png", "svg"].includes(v),
    ),
    ["json", "bpmn", "archimate", "png", "svg"],
  );
  assert.equal(offered.length, 6);
  await dialog
    .getByRole("combobox", { name: "Format d’export" })
    .selectOption("bpmn");
  const note =
    "BPMN 2.0 XML n’exporte que les éléments de sa norme. Laissés de côté : éléments d’autres bibliothèques (2) et liens vers eux (0).";
  await dialog.getByRole("note").filter({ hasText: note }).waitFor();
  await dialog.getByRole("button", { name: "Exporter", exact: true }).click();
  await dialog.getByRole("listitem").filter({ hasText: note }).waitFor();
  await page.screenshot({
    path: "reports/screenshots/export/bpmn-partiel.png",
  });

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog
      .getByRole("button", {
        name: "Télécharger avec ces adaptations",
        exact: true,
      })
      .click(),
  ]);
  assert.equal(download.suggestedFilename(), "Canevas mixte.bpmn");
  const exported = await readFile(await download.path(), "utf8");
  const back = (await bpmnCodec.decode(exported, registry)).value;
  assert.deepEqual(
    back.nodes.map((n) => [n.shapeId, n.label]),
    [
      ["bpmn:start-event", ""],
      ["bpmn:task", "Traiter la demande"],
    ],
  );
  assert.equal(back.edges.length, 1);
  await page.keyboard.press("Escape");

  // A BPMN file from another modeler: extensions reported, process created.
  const foreign = exported
    .replace(
      "<bpmn:definitions ",
      '<bpmn:definitions xmlns:vendor="https://example.com/vendor" vendor:executionPlatform="Engine" ',
    )
    .replace('isExecutable="false"', 'isExecutable="true"')
    .replace(
      /(<bpmn:task [^>]*>)/,
      '$1<bpmn:extensionElements><vendor:taskDefinition type="x" /></bpmn:extensionElements>',
    );
  const file = join(temp, "autre-outil.bpmn");
  await writeFile(file, foreign);
  // A fresh tab: the editor route stays mounted across hash changes.
  page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  await page
    .getByRole("button", { name: "Créer un schéma", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: /^Importer un schéma/ }).click();
  dialog = page.locator(".import-process");
  await dialog.waitFor();
  await dialog.getByRole("combobox", { name: "Format" }).selectOption("bpmn");
  await dialog.getByLabel("Fichier", { exact: true }).setInputFiles(file);
  await dialog.getByText("2 éléments · 1 relations", { exact: true }).waitFor();
  // Modeling 1.0.0 (cc94b9e): vendor attributes, extensions and isExecutable are part of
  // standard BPMN files and no longer reported; nothing to adapt, nothing to accept.
  assert.equal(
    await dialog
      .getByLabel("J’accepte ces adaptations", { exact: true })
      .count(),
    0,
  );
  await dialog
    .getByRole("button", { name: "Créer le schéma", exact: true })
    .click();
  await page.waitForURL(/#modeling\//);
  await page.locator(".react-flow__node").nth(1).waitFor();

  // An element that cannot be drawn is named in the adaptations; the rest imports.
  page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  await page
    .getByRole("button", { name: "Créer un schéma", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: /^Importer un schéma/ }).click();
  dialog = page.locator(".import-process");
  await dialog.waitFor();
  await dialog.getByRole("combobox", { name: "Format" }).selectOption("bpmn");
  await writeFile(
    file,
    exported.replace(
      "<bpmn:sequenceFlow",
      '<bpmn:transaction id="Tx_1" /><bpmn:sequenceFlow',
    ),
  );
  await dialog.getByLabel("Fichier", { exact: true }).setInputFiles(file);
  await dialog.getByText("2 éléments · 1 relations", { exact: true }).waitFor();
  await dialog
    .getByRole("listitem")
    .filter({ hasText: "Éléments BPMN non repris : Transaction (1)." })
    .waitFor();
  // Import into an open canvas: format recognized from the content, placed beside, then replacing.
  const target = await seed(catalog, "Import dans le canevas", (doc) =>
    addNode(doc, registry, "bpmn:task", { x: 0, y: 0 }, "Existant"),
  );
  const xmlFile = join(temp, "processus.xml");
  await writeFile(xmlFile, exported);
  const canvasDocument = async () =>
    (await request(`/processes/${target}/document`)).document;
  const until = async (check) => {
    for (let i = 0; i < 50; i++) {
      const doc = await canvasDocument();
      if (check(doc)) return doc;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("Import non enregistré");
  };
  page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/#modeling/${target}?mode=edit`);
  await page.locator(".react-flow__node").first().waitFor();
  const openImport = async () => {
    await page
      .getByRole("toolbar", { name: "Actions du schéma", exact: true })
      .getByRole("button", { name: "Importer dans le schéma", exact: true })
      .click();
    const d = page
      .getByRole("dialog")
      .filter({ hasText: "Importer dans ce schéma" });
    await d.waitFor();
    await d.getByLabel(/^Fichier/).setInputFiles(xmlFile);
    await d.getByText("2 éléments · 1 relations", { exact: true }).waitFor();
    assert.equal(
      await d.getByRole("combobox", { name: "Format reconnu" }).inputValue(),
      "bpmn",
    );
    // A Scalengi export reads back as drawn: nothing to adapt, nothing to accept.
    assert.equal(
      await d.getByLabel("J’accepte ces adaptations", { exact: true }).count(),
      0,
    );
    return d;
  };
  dialog = await openImport();
  await page.screenshot({
    path: "reports/screenshots/export/import-canevas.png",
  });
  await dialog.getByRole("button", { name: "Importer", exact: true }).click();
  const beside = await until((doc) => doc.nodes.length === 3);
  const existing = beside.nodes.find((n) => n.label === "Existant");
  const added = beside.nodes.filter((n) => n !== existing);
  assert.ok(
    added.every(
      (n) => n.position.x >= existing.position.x + existing.size.width,
    ),
    "imported shapes land to the right",
  );
  assert.equal(beside.edges.length, 1);
  await page.locator(".react-flow__node").nth(2).waitFor();
  dialog = await openImport();
  await dialog
    .getByLabel("Remplacer le contenu du schéma", { exact: true })
    .check();
  await dialog
    .getByText("Capturez une version avant", { exact: false })
    .waitFor();
  await dialog
    .getByRole("button", { name: "Remplacer le contenu", exact: true })
    .click();
  const replaced = await until((doc) => doc.nodes.length === 2);
  assert.ok(!replaced.nodes.some((n) => n.label === "Existant"));
  assert.equal(replaced.title, "Import dans le canevas");
  // Boundary events and call activities: the import reaches the server and keeps the attachment.
  let rich = addNode(createDocument("Attachés"), registry, "bpmn:start-event", {
    x: 0,
    y: 20,
  });
  rich = addNode(
    rich,
    registry,
    "bpmn:call-activity",
    { x: 120, y: 0 },
    "Sous-processus appelé",
  );
  const call = rich.nodes[1];
  rich = addNode(
    rich,
    registry,
    "bpmn:catch-timer",
    { x: call.position.x + call.size.width / 2 - 18, y: call.size.height - 18 },
    "Délai",
  );
  rich = addNode(rich, registry, "bpmn:end-event", { x: 400, y: 20 });
  rich = connectNodes(rich, rich.nodes[0].id, call.id);
  rich = connectNodes(rich, call.id, rich.nodes[3].id);
  assert.equal(rich.nodes[2].attachedToId, call.id);
  const richFile = join(temp, "attaches.bpmn");
  await writeFile(richFile, (await bpmnCodec.encode(rich, registry)).value);
  const attached = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Événements attachés",
    })
  ).id;
  page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/#modeling/${attached}?mode=edit`);
  await page
    .getByRole("toolbar", { name: "Actions du schéma", exact: true })
    .getByRole("button", { name: "Importer dans le schéma", exact: true })
    .click();
  dialog = page
    .getByRole("dialog")
    .filter({ hasText: "Importer dans ce schéma" });
  await dialog.waitFor();
  await dialog.getByLabel(/^Fichier/).setInputFiles(richFile);
  await dialog.getByText("4 éléments · 2 relations", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Importer", exact: true }).click();
  const stored = await (async () => {
    for (let i = 0; i < 50; i++) {
      const doc = (await request(`/processes/${attached}/document`)).document;
      if (doc.nodes.length === 4) return doc;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("Import non enregistré");
  })();
  const host = stored.nodes.find((n) => n.shapeId === "bpmn:call-activity");
  const timer = stored.nodes.find((n) => n.shapeId === "bpmn:boundary-timer");
  assert.ok(host && timer, "call activity and boundary timer stored");
  assert.equal(timer.attachedToId, host.id);
  await page.locator(".react-flow__node").nth(3).waitFor();
  await page.screenshot({
    path: "reports/screenshots/export/import-attaches.png",
  });
  // Expanded sub-process and vertical pool: the content stays in its
  // sub-process, lanes stand side by side, and the server stores both.
  let boxes = addNode(
    createDocument("Conteneurs"),
    registry,
    "bpmn:pool",
    { x: 0, y: 0 },
    "Entrepôt",
  );
  boxes.nodes[0].properties = { "bpmn:isHorizontal": false };
  boxes.nodes[0].size = { width: 620, height: 520 };
  boxes = addPartition(boxes, registry, boxes.nodes[0].id);
  boxes = addPartition(boxes, registry, boxes.nodes[0].id);
  const [, laneA, laneB] = boxes.nodes;
  boxes = addNode(
    boxes,
    registry,
    "bpmn:expanded-sub-process",
    { x: laneA.position.x + 40, y: 120 },
    "Préparer",
  );
  const frame = boxes.nodes.at(-1);
  boxes = addNode(
    boxes,
    registry,
    "bpmn:task",
    { x: frame.position.x + 40, y: frame.position.y + 60 },
    "Emballer",
  );
  boxes = addNode(
    boxes,
    registry,
    "bpmn:end-event",
    { x: laneB.position.x + 52, y: 400 },
    "Expédié",
  );
  boxes = connectNodes(boxes, frame.id, boxes.nodes.at(-1).id);
  assert.equal(boxes.nodes.at(-2).parentId, frame.id);
  assert.equal(frame.parentId, laneA.id);
  assert.equal(boxes.nodes.at(-1).parentId, laneB.id);
  const boxesFile = join(temp, "conteneurs.bpmn");
  await writeFile(boxesFile, (await bpmnCodec.encode(boxes, registry)).value);
  const containers = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Sous-processus et pool verticale",
    })
  ).id;
  page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/#modeling/${containers}?mode=edit`);
  await page
    .getByRole("toolbar", { name: "Actions du schéma", exact: true })
    .getByRole("button", { name: "Importer dans le schéma", exact: true })
    .click();
  dialog = page
    .getByRole("dialog")
    .filter({ hasText: "Importer dans ce schéma" });
  await dialog.waitFor();
  await dialog.getByLabel(/^Fichier/).setInputFiles(boxesFile);
  await dialog.getByText("6 éléments", { exact: false }).waitFor();
  await dialog.getByRole("button", { name: "Importer", exact: true }).click();
  const nested = await (async () => {
    for (let i = 0; i < 50; i++) {
      const doc = (await request(`/processes/${containers}/document`)).document;
      if (doc.nodes.length === 6) return doc;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("Import non enregistré");
  })();
  const byLabel = new Map(nested.nodes.map((n) => [n.label, n]));
  assert.equal(byLabel.get("Préparer").shapeId, "bpmn:expanded-sub-process");
  assert.equal(byLabel.get("Emballer").parentId, byLabel.get("Préparer").id);
  const storedPool = nested.nodes.find((n) => n.shapeId === "bpmn:pool");
  assert.equal(storedPool.properties["bpmn:isHorizontal"], false);
  const lanes = nested.nodes
    .filter((n) => n.shapeId === "bpmn:lane")
    .sort((a, b) => a.position.x - b.position.x);
  assert.equal(lanes[0].position.y, lanes[1].position.y, "lanes side by side");
  assert.equal(lanes[0].position.x + lanes[0].size.width, lanes[1].position.x);
  await page.locator(".react-flow__node").nth(5).waitFor();
  await page.locator(".sd-vertical.sd-pool").waitFor();
  await page.locator(".sd-container.sd-expanded").waitFor();
  await page.screenshot({
    path: "reports/screenshots/export/import-conteneurs.png",
  });
  // A link's text moved by hand stays after a reload.
  const labelled = await seed(catalog, "Texte de lien", (doc) => {
    let d = addNode(doc, registry, "core:activity", { x: 0, y: 0 }, "Demander");
    d = addNode(d, registry, "core:activity", { x: 420, y: 0 }, "Valider");
    d = connectNodes(d, d.nodes[0].id, d.nodes[1].id);
    return { ...d, edges: [{ ...d.edges[0], label: "Oui" }] };
  });
  page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/#modeling/${labelled}?mode=edit`);
  const linkText = page.locator(".react-flow__edge-text", { hasText: "Oui" });
  await linkText.waitFor();
  const centre = async () => {
    const b = await linkText.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const home = await centre();
  const linkPath = await page
    .locator(".react-flow__edge-path")
    .first()
    .boundingBox();
  await page.mouse.click(
    linkPath.x + linkPath.width * 0.25,
    linkPath.y + linkPath.height / 2,
  );
  const grip = page.locator(".sd-link-label-grip");
  await grip.waitFor();
  const g = await grip.boundingBox();
  const from = { x: g.x + 3, y: g.y + g.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y - 25, { steps: 5 });
  await page.mouse.move(from.x, from.y - 50, { steps: 5 });
  await page.mouse.up();
  const movedLink = await (async () => {
    for (let i = 0; i < 50; i++) {
      const doc = (await request(`/processes/${labelled}/document`)).document;
      if (doc.edges[0].labelPosition?.offset?.y < -10) return doc;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("Texte de lien non enregistré");
  })();
  assert.ok(
    movedLink.edges[0].labelPosition.offset.y < -10,
    JSON.stringify(movedLink.edges[0].labelPosition),
  );
  await page.reload();
  await linkText.waitFor();
  const after = await centre();
  assert.ok(
    home.y - after.y > 30,
    `moved text kept after reload: ${home.y} → ${after.y}`,
  );
  assert.ok(Math.abs(after.x - home.x) < 5);
  await page.screenshot({
    path: "reports/screenshots/export/texte-lien-deplace.png",
  });
  assert.deepEqual(errors, []);
  console.log("Export formats recipe: OK");
} finally {
  await browser?.close();
  await app.close();
  await database.close?.();
  await rm(temp, { recursive: true, force: true });
}
