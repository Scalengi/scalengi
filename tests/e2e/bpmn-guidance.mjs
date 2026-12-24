import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
import {
  addNode,
  addPartition,
  connectNodes,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";

assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL);
const admin = new pg.Pool({
  connectionString: process.env.TEST_ADMIN_DATABASE_URL,
});
const users = ["Alice BPMN", "Bob BPMN"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `bpmn51-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const origin = "http://127.0.0.1:8251";
const app = await createApp(
  { WEB_ROOT: resolve("apps/web/dist") },
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const session = users.find(
          (item) => cookie === `scalengi_session=${item.user.id}`,
        );
        if (!session) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return session;
      },
    },
  },
);
const captures = resolve("reports/screenshots/bpmn-guidance");
let organization, browser;
async function request(path, method = "GET", payload, user = users[0]) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Atelier BPMN",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
  });
  const catalog = (
    await request("/catalogs", "POST", { name: "BPMN", libraryKeys: ["bpmn"] })
  ).id;
  const process = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Lanes et aide BPMN",
    })
  ).id;
  const initial = await request(`/processes/${process}/document`);
  const registry = createRegistryFromLibraries(bundledLibraries);
  let document = addNode(
    initial.document,
    registry,
    "bpmn:pool",
    { x: 80, y: 80 },
    "Processus",
  );
  const poolId = document.nodes[0].id;
  document = addPartition(
    addPartition(document, registry, poolId),
    registry,
    poolId,
  );
  const lanes = document.nodes
    .filter((node) => node.shapeId === "bpmn:lane")
    .sort((a, b) => a.position.y - b.position.y);
  document = addNode(
    document,
    registry,
    "bpmn:end-event",
    { x: 220, y: 130 },
    "Fin",
  );
  const end = document.nodes.at(-1).id;
  document = addNode(
    document,
    registry,
    "bpmn:task",
    { x: 370, y: 130 },
    "Activité",
  );
  const task = document.nodes.at(-1).id;
  document = {
    ...document,
    nodes: document.nodes.map((node) =>
      [end, task].includes(node.id) ? { ...node, parentId: lanes[0].id } : node,
    ),
  };
  const tx = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: 0,
  });
  const sessionId = (
    await request(`/processes/${process}/document/live/sessions`, "POST", {})
  ).sessionId;
  const held = await request(
    `/processes/${process}/document/live/${sessionId}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(tx),
    },
  );
  await request(`/processes/${process}/document/transactions`, "POST", {
    transaction: tx,
    sessionId,
    locks: held.locks
      .filter((lock) => lock.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${process}/document/live/${sessionId}`, "DELETE");
  await app.listen({ host: "127.0.0.1", port: 8251 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: users[0].user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  const errors = [],
    failedLive = [],
    previews = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", async (response) => {
    if (response.status() >= 400 && response.url().includes("/api/v1/")) {
      console.log(
        "Refused test request",
        response.status(),
        new URL(response.url()).pathname,
        await response.text(),
      );
      if (response.url().includes("/live/")) failedLive.push(response.status());
    }
  });
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/live/")) {
      const data = request.postDataJSON();
      if (data?.interaction?.nodes?.length) previews.push(data);
    }
  });
  await mkdir(captures, { recursive: true });
  await page.goto(origin + `/#modeling/${process}?mode=edit`);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  const canvas = page.locator(".modeling-canvas");
  const initialBox = await canvas.boundingBox();
  const height = async () =>
    (await request(`/processes/${process}/document`)).document.nodes.find(
      (node) => node.id === lanes[0].id,
    ).size.height;
  const firstHeight = await height();
  const separator = page
    .locator(`.react-flow__node[data-id="${lanes[0].id}"]`)
    .getByRole("separator", { name: "Hauteur de la lane" });
  const box = await separator.boundingBox();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + 25, { steps: 12 });
  await page.waitForTimeout(250);
  await page.mouse.up();
  await expect.poll(height).toBeGreaterThan(firstHeight);
  assert(previews.length > 0, "A real preview must be sent");
  assert(
    previews.every((frame) =>
      frame.interaction.nodes.every((node) => frame.lockIds.includes(node.id)),
    ),
    "Every preview node must be included in lease acquisition",
  );
  assert.deepEqual(
    failedLive,
    [],
    "Lane resize must never cause a refused preview or reconnection",
  );
  const pointerHeight = await height();
  await separator.focus();
  await separator.press("ArrowDown");
  await expect.poll(height).toBeGreaterThan(pointerHeight);
  await page.reload();
  await page.locator(".sd-workbench").waitFor();
  await expect.poll(height).toBeGreaterThan(pointerHeight);
  await page.screenshot({
    path: resolve(captures, "lanes-redimensionnees.png"),
    animations: "disabled",
  });
  await page.goto(origin + "/#settings/modeling");
  const guidance = page.getByRole("switch", { name: /BPMN 2\.0/ });
  // One switch per library, all off by default.
  for (const name of [/BPMN 2\.0/, /ArchiMate/, /GRAFCET/, /UML 2\.5\.1/])
    await expect(page.getByRole("switch", { name })).not.toBeChecked();
  await expect(guidance).not.toBeChecked();
  await guidance.check();
  // One « Enregistrer » in the page bar, shown once a card changed.
  await page
    .getByRole("group", { name: "Modifications non enregistrées", exact: true })
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect
    .poll(async () => (await request("/organization/modeling-guidance")).bpmn)
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "reglage-bpmn.png"),
    animations: "disabled",
  });
  await page.goto(origin + `/#modeling/${process}?mode=edit`);
  await page.locator(".sd-workbench").waitFor();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  const source = page.locator(`.react-flow__node[data-id="${end}"]`),
    target = page.locator(`.react-flow__node[data-id="${task}"]`);
  // Alpha.24: a single tool, links are drawn from the source's outline.
  // Measured once the canvas has finished fitting the diagram.
  const settled = async (locator) => {
    let last;
    for (;;) {
      const box = await locator.boundingBox();
      if (last && box && JSON.stringify(box) === JSON.stringify(last))
        return box;
      last = box;
      await page.waitForTimeout(100);
    }
  };
  const connect = async () => {
    const a = await settled(source),
      b = await settled(target);
    // On the outline, diagonally: the quick-add arrows sit at the middle of each side.
    const r = Math.min(a.width, a.height) / 2,
      d = (r + 2) * Math.SQRT1_2;
    await page.mouse.move(a.x + a.width / 2 + d, a.y + a.height / 2 - d, {
      steps: 3,
    });
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 });
    await page.mouse.up();
  };
  await connect();
  const hint = page.locator(".sd-canvas-notice");
  await expect(hint).toBeVisible();
  assert((await hint.textContent()).length < 180, "Guidance should be brief");
  assert(
    (await hint.boundingBox()).y > 450,
    "Guidance is beside the tools, never at the top",
  );
  assert.equal(
    (await request(`/processes/${process}/document`)).document.edges.length,
    0,
  );
  assert.deepEqual(
    await canvas.boundingBox(),
    initialBox,
    "Advice must not change canvas geometry",
  );
  await page.screenshot({
    path: resolve(captures, "conseil-bpmn-court.png"),
    animations: "disabled",
  });
  await hint.getByRole("button", { name: "Fermer le conseil" }).click();
  await expect(hint).toHaveCount(0);
  await request("/organization/modeling-guidance", "PUT", {
    bpmn: false,
    archimate: false,
    grafcet: false,
    uml: false,
  });
  await page.reload();
  await page.locator(".sd-workbench").waitFor();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await connect();
  await expect
    .poll(
      async () =>
        (await request(`/processes/${process}/document`)).document.edges.length,
    )
    .toBe(1);
  await page.reload();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await expect(page.locator('.modeling-page > [role="alert"]')).toHaveCount(0);
  // Automatic layout, next to the library choice: one saved change that keeps every
  // element and link, and one undo brings the diagram back.
  const untidy = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "À mettre en forme",
    })
  ).id;
  const empty = await request(`/processes/${untidy}/document`);
  let scattered = empty.document;
  for (const [shape, x, y, label] of [
    ["bpmn:end-event", 80, 60, "Livré"],
    ["bpmn:start-event", 620, 420, "Commande"],
    ["bpmn:task", 300, 300, "Préparer"],
    ["bpmn:task", 90, 380, "Expédier"],
  ])
    scattered = addNode(scattered, registry, shape, { x, y }, label);
  const [last, first, prepare, ship] = scattered.nodes.map((node) => node.id);
  for (const [from, to] of [
    [first, prepare],
    [prepare, ship],
    [ship, last],
  ])
    scattered = connectNodes(scattered, from, to);
  await request(`/processes/${untidy}/document/transactions`, "POST", {
    sessionId: (
      await request(`/processes/${untidy}/document/live/sessions`, "POST", {})
    ).sessionId,
    locks: [],
    transaction: createTransaction(empty.document, scattered, {
      id: randomUUID(),
      baseRevision: empty.revision,
    }),
  });
  await page.goto(origin + `/#modeling/${untidy}?mode=edit`);
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
  const content = async () => {
    const { document } = await request(`/processes/${untidy}/document`);
    return {
      x: (id) => document.nodes.find((node) => node.id === id).position.x,
      ids: [...document.nodes, ...document.edges].map((e) => e.id).sort(),
      places: JSON.stringify(
        document.nodes
          .map((n) => [n.id, n.position, n.size])
          .sort((a, b) => a[0].localeCompare(b[0])),
      ),
    };
  };
  const before = await content();
  const paletteButton = page.getByRole("button", {
    name: "Mettre en forme",
    exact: true,
  });
  if (!(await paletteButton.isVisible()))
    await page
      .getByRole("button", { name: "Bibliothèque", exact: true })
      .first()
      .click();
  await paletteButton.click();
  await page
    .getByRole("menuitem", { name: "De gauche à droite", exact: true })
    .click();
  await expect
    .poll(async () => (await content()).places)
    .not.toBe(before.places);
  const tidy = await content();
  assert.deepEqual(tidy.ids, before.ids);
  const order = [first, prepare, ship, last].map((id) => tidy.x(id));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
    "The flow reads from left to right",
  );
  await page.waitForTimeout(600);
  await page.screenshot({
    path: resolve(captures, "mise-en-forme.png"),
    animations: "disabled",
  });
  await page.locator(".react-flow__node").first().click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await content()).places).toBe(before.places);
  // A diagram that breaks BPMN rules (its end event has an outgoing link) is
  // tidied too: guidance is optional, so such diagrams exist.
  await page.goto(origin + `/#modeling/${process}?mode=edit`);
  await page.locator(`.react-flow__node[data-id="${end}"]`).waitFor();
  const loose = async () =>
    JSON.stringify(
      (await request(`/processes/${process}/document`)).document.nodes.map(
        (node) => [node.id, node.position, node.size],
      ),
    );
  const untouched = await loose();
  if (!(await paletteButton.isVisible()))
    await page
      .getByRole("button", { name: "Bibliothèque", exact: true })
      .first()
      .click();
  await paletteButton.click();
  await page
    .getByRole("menuitem", { name: "De haut en bas", exact: true })
    .click();
  await expect.poll(loose).not.toBe(untouched);
  await expect(page.locator('.modeling-page > [role="alert"]')).toHaveCount(0);
  const readerContext = await browser.newContext();
  await readerContext.addCookies([
    { name: "scalengi_session", value: users[1].user.id, url: origin },
  ]);
  const reader = await readerContext.newPage();
  await reader.goto(origin + "/#settings/modeling");
  // A member does not open the modeling settings: no switch, the refusal instead.
  await expect(
    reader.getByText("Votre rôle d’accès n’ouvre pas cette rubrique.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(reader.getByRole("switch", { name: /GRAFCET/ })).toHaveCount(0);
  await readerContext.close();
  assert.deepEqual(errors, []);
  console.log(
    "BPMN lane/guidance browser passed: pointer and keyboard resize, preview leases, no reconnection, persistence, admin setting, short bottom hint without layout shift, free links, automatic layout with undo and reader restriction.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "audit_events",
      "modeling_sessions",
      "processes",
      "catalog_permissions",
      "categories",
      "catalogs",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [organization],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((user) => user.user.id),
  ]);
  await admin.end();
}
