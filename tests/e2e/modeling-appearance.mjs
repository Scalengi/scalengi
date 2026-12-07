import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { chromium } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
const requireService = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
);
const pg = requireService("pg");
import {
  addNode,
  connectNodes,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";
const registry = createRegistryFromLibraries(bundledLibraries);
assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const actor = {
  user: {
    id: randomUUID(),
    email: `appearance-${randomUUID()}@scalengi.invalid`,
    displayName: "Recette style",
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
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      metamodel: "empty",
      name: "Recette isolée Scalengi Atelier",
    })
  ).id;
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Identité visuelle",
      libraryKeys: ["bpmn", "organization", "capabilities", "c4"],
    })
  ).id;
  const processId = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Parcours client · Scalengi",
    })
  ).id;
  const initial = await request(`/processes/${processId}/document`);
  let document = initial.document;
  for (const [shape, label, x, y] of [
    ["bpmn:start-event", "Demande reçue", 50, 100],
    ["bpmn:user-task", "Comprendre le besoin", 180, 88],
    ["bpmn:exclusive-gateway", "Dossier complet ?", 410, 92],
    ["bpmn:service-task", "Préparer la réponse", 565, 88],
    ["bpmn:end-event", "Réponse envoyée", 800, 100],
    ["organization:team", "Équipe relation client", 40, 340],
    ["capabilities:value-stream", "Accompagner le client", 310, 340],
    ["c4:data-store", "Référentiel client", 610, 320],
  ])
    document = addNode(document, registry, shape, { x, y }, label);
  for (let i = 0; i < 4; i++)
    document = connectNodes(
      document,
      document.nodes[i].id,
      document.nodes[i + 1].id,
    );
  document.nodes[1].style = { fontSize: 13, strokeWidth: 2.5 };
  document.nodes[7].properties = {
    technology: "PostgreSQL",
    description: "Historique et demandes",
  };
  const transaction = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: 0,
  });
  const seedSession = (
    await request(`/processes/${processId}/document/live/sessions`, "POST", {})
  ).sessionId;
  const live = await request(
    `/processes/${processId}/document/live/${seedSession}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(transaction),
    },
  );
  await request(`/processes/${processId}/document/transactions`, "POST", {
    transaction,
    sessionId: seedSession,
    locks: live.locks
      .filter((l) => l.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(
    `/processes/${processId}/document/live/${seedSession}`,
    "DELETE",
  );
  await app.listen({ host: "127.0.0.1", port: 8195 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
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
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/#modeling/${processId}?mode=edit`);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await page.locator(".react-flow__node").last().waitFor();
  await mkdir("reports/screenshots/atelier", { recursive: true });
  await page.screenshot({
    path: "reports/screenshots/atelier/desktop.png",
    animations: "disabled",
  });
  const task = page
    .locator(".react-flow__node")
    .filter({ hasText: "Comprendre le besoin" });
  assert.equal(
    await task
      .locator(".sd-shape-visual:not(.sd-selection-outline) > rect")
      .getAttribute("fill"),
    "#ffffff",
  );
  assert.equal(
    await task
      .locator(".sd-shape-visual:not(.sd-selection-outline) > rect")
      .getAttribute("stroke"),
    "#000000",
  );
  await task.click();
  const inspector = page.locator("[data-diagram-inspector]");
  const sharedFrame = await inspector.elementHandle(),
    sharedCanvas = await page.locator(".react-flow").elementHandle();
  assert(sharedFrame && sharedCanvas);
  const resize = inspector.getByRole("separator", {
    name: "Largeur du panneau",
    exact: true,
  });
  await resize.focus();
  for (let i = 0; i < 3; i++) await resize.press("ArrowLeft");
  const sameFrame = async () => {
    assert.equal(
      await inspector.count(),
      1,
      "Exactly one inspector may be mounted",
    );
    assert(
      await sharedFrame.evaluate(
        (element) =>
          element === document.querySelector("[data-diagram-inspector]"),
      ),
      "Inspector frame must be reused",
    );
    assert(
      await sharedCanvas.evaluate(
        (element) => element === document.querySelector(".react-flow"),
      ),
      "Opening properties must keep the canvas",
    );
    assert.equal(
      await inspector.evaluate(
        (element) => element.getBoundingClientRect().width,
      ),
      400,
    );
  };
  const otherTask = page
    .locator(".react-flow__node")
    .filter({ hasText: "Préparer la réponse" });
  await otherTask.click();
  await sameFrame();
  assert.equal(
    await inspector
      .getByRole("textbox", { name: "Libellé", exact: true })
      .inputValue(),
    "Préparer la réponse",
  );
  await page.getByRole("button", { name: "Fiche", exact: true }).click();
  await sameFrame();
  await inspector
    .getByRole("heading", { name: "Fiche du schéma", exact: true })
    .waitFor();
  await task.click();
  await sameFrame();
  assert.equal(
    await inspector
      .getByRole("textbox", { name: "Libellé", exact: true })
      .inputValue(),
    "Comprendre le besoin",
  );
  // Comments are a reading tool: the editing dock offers none.
  assert.equal(
    await page.getByRole("button", { name: "Commenter", exact: true }).count(),
    0,
  );
  await mkdir("reports/screenshots/inspector", { recursive: true });
  await otherTask.click();
  await sameFrame();
  assert.equal(
    await inspector
      .getByRole("textbox", { name: "Libellé", exact: true })
      .inputValue(),
    "Préparer la réponse",
  );
  assert.equal(
    (await request(`/processes/${processId}/document`)).revision,
    1,
    "Inspector navigation never writes the document",
  );
  await page.screenshot({
    path: "reports/screenshots/inspector/properties-desktop.png",
    animations: "disabled",
  });
  await task.click();
  await page.getByRole("tab", { name: "Style", exact: true }).click();
  await page
    .getByRole("button", { name: "Appliquer la palette Sauge", exact: true })
    .click();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[role="status"]')].some((el) =>
      el.textContent?.includes("Révision 2"),
    ),
  );
  const saved = await request(`/processes/${processId}/document`);
  assert.deepEqual(
    saved.document.nodes.map((n) => n.id),
    document.nodes.map((n) => n.id),
  );
  assert.deepEqual(saved.document.edges, document.edges);
  assert.deepEqual(
    saved.document.nodes.find((n) => n.id === document.nodes[1].id).style,
    {
      fontSize: 13,
      strokeWidth: 2.5,
      fill: "#eef8f3",
      stroke: "#5b8875",
      textColor: "#315b4b",
    },
  );
  await page.screenshot({
    path: "reports/screenshots/atelier/personnalisation.png",
    animations: "disabled",
  });
  await page.reload();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  assert.deepEqual(
    (await request(`/processes/${processId}/document`)).document,
    saved.document,
  );
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await page.screenshot({
    path: "reports/screenshots/atelier/dark.png",
    animations: "disabled",
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    390,
  );
  await page.screenshot({
    path: "reports/screenshots/atelier/mobile.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  assert.equal((await request(`/processes/${processId}/document`)).revision, 2);
  assert.deepEqual(errors, []);
  console.log(
    "Scalengi Atelier passed: mixed BPMN and business shapes, palette in native host inspector, one atomic save, preserved font/width/IDs/relations, reload, dark/mobile and view mode.",
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "process_version_restores",
      "modeling_process_links",
      "modeling_link_heads",
      "modeling_responsibilities",
      "modeling_responsibility_heads",
      "process_version_events",
      "process_versions",
      "audit_events",
      "favorites",
      "processes",
      "catalog_permissions",
      "categories",
      "catalogs",
      "role_members",
      "business_roles",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [organization],
      );
  await admin.query("DELETE FROM accounts WHERE id=$1", [actor.user.id]);
  await admin.end();
}
