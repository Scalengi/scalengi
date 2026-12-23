// Open core edition recipe (ADR 0030): `cargo build --no-default-features` binary and `build:core` assets.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
if (process.env.SCALENGI_CORE_EDITION !== "1")
  throw new Error("Run through scripts/test-workspace.py --core-browser");
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const user = {
  user: {
    id: randomUUID(),
    email: `core-${randomUUID()}@scalengi.invalid`,
    displayName: "Responsable qualité",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8247";
const app = await createApp(
  {
    WEB_ROOT: resolve(
      process.env.SCALENGI_BROWSER_WEB_ROOT ?? "apps/web/dist-core",
    ),
  },
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        if (cookie !== `scalengi_session=${user.user.id}`)
          throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return user;
      },
    },
  },
);
let organization, browser;
async function request(path, method = "GET", payload) {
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
// Inventory and Views belong to the core (ADR 0034): only the optional extensions stay silent.
const optional =
  /\/api\/v1\/(?:variables|telemetry|feedbacks|feedback-reports)(?:\/|\?|$)|\/cases(?:\/|\?|$)/;
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      name: "Atelier open core",
      metamodel: "enterprise",
    })
  ).id;
  const catalog = (await request("/catalogs", "POST", { name: "Qualité" })).id;
  const process = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traiter une réclamation",
    })
  ).id;
  await app.listen({ host: "127.0.0.1", port: 8247 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: user.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage(),
    errors = [],
    calls = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (r) => {
    if (optional.test(new URL(r.url()).pathname))
      calls.push(new URL(r.url()).pathname);
  });
  const captures = resolve("reports/screenshots/core-edition-1");
  await mkdir(captures, { recursive: true });
  await page.goto(origin + "/#home");
  const sidebar = page.getByRole("complementary", {
    name: "Navigation Scalengi",
  });
  await expect(
    sidebar.getByRole("link", { name: "Catalogues", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("link", { name: "Inventaires", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("link", { name: "Rapports", exact: true }),
  ).toHaveCount(0);
  for (const name of ["Variables", "Remontées terrain"])
    await expect(sidebar.getByRole("link", { name, exact: true })).toHaveCount(
      0,
    );
  await expect(
    page.getByRole("heading", { name: "Vos favoris" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Feedbacks récents" }),
  ).toHaveCount(0);
  await page.screenshot({
    path: resolve(captures, "core-accueil.png"),
    animations: "disabled",
  });
  // Extension pages do not exist in this edition: links fall back to the home page.
  await page.goto(origin + "/#variables");
  await expect(
    page.getByRole("heading", { name: "Module désactivé" }),
  ).toHaveCount(0);
  await page.goto(origin + "/#settings/modules");
  const tabs = page.getByRole("navigation", {
    name: "Paramètres de l’outil",
    exact: true,
  });
  // Modules is a tab of its own, its switches saved explicitly.
  await expect(
    tabs.getByRole("button", { name: "Modules", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    tabs.getByRole("button", { name: "Métamodèle", exact: true }),
  ).toBeVisible();
  const saveModules = async () => {
    const save = page.getByRole("button", { name: "Enregistrer", exact: true });
    await save.click();
    await expect(save).toBeHidden();
  };
  // ADR 0034: Inventory is installed and each organization can switch it off; Views was removed.
  const modules = page.getByRole("region", {
    name: "Modules de l’organisation",
    exact: true,
  });
  await expect(
    modules.getByRole("switch", { name: "Inventaires", exact: true }),
  ).toBeChecked();
  await expect(
    modules.getByRole("switch", { name: "Rapports (Views)", exact: true }),
  ).toHaveCount(0);
  await expect(
    modules.getByRole("switch", { name: "Remontées terrain", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: resolve(captures, "core-modules.png"),
    animations: "disabled",
  });
  await modules
    .getByRole("switch", { name: "Inventaires", exact: true })
    .click();
  await expect(
    modules.getByRole("switch", { name: "Inventaires", exact: true }),
  ).not.toBeChecked();
  await saveModules();
  await expect(
    sidebar.getByRole("link", { name: "Inventaires", exact: true }),
  ).toHaveCount(0);
  await page.goto(origin + "/#inventory");
  await expect(
    page.getByRole("heading", { name: "Module désactivé" }),
  ).toBeVisible();
  await page.goto(origin + "/#settings/modules");
  await modules
    .getByRole("switch", { name: "Inventaires", exact: true })
    .click();
  await expect(
    modules.getByRole("switch", { name: "Inventaires", exact: true }),
  ).toBeChecked();
  await saveModules();
  await expect(
    sidebar.getByRole("link", { name: "Inventaires", exact: true }),
  ).toBeVisible();
  await expect(
    tabs.getByRole("button", { name: "Catalogues", exact: true }),
  ).toBeVisible();
  await page.goto(origin + `/#modeling/${process}?mode=edit`);
  await page.locator(".sd-workbench").waitFor();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  for (const name of ["Suivi des données", "Jetons", "Commenter"])
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
      0,
    );
  await expect(
    page.getByRole("button", { name: "Tableau RACI", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Historique des versions", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "core-modeling.png"),
    animations: "disabled",
  });
  // Calm header, empty diagram guidance, single fit command, distinct toggles.
  const captures48 = resolve("reports/screenshots/core-edition-2");
  await mkdir(captures48, { recursive: true });
  const status = page.locator('.modeling-summary [role="status"]');
  await expect(status).toContainText("Révision 0");
  await expect(status.locator(".sr-only").first()).toHaveText("Enregistré");
  await expect(page.locator(".modeling-participants")).toHaveCount(0);
  await expect(page.locator(".react-flow__controls")).toHaveCount(0);
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0);
  const hint = page.getByRole("note").filter({ hasText: "Ce schéma est vide" });
  await expect(hint).toBeVisible();
  await page.screenshot({
    path: resolve(captures48, "schema-vide.png"),
    animations: "disabled",
  });
  await hint
    .getByRole("button", { name: "Ouvrir la bibliothèque", exact: true })
    .click();
  await expect(hint).toHaveCount(0);
  const library = page.getByRole("button", {
    name: "Bibliothèque",
    exact: true,
  });
  await expect(library).toHaveAttribute("aria-pressed", "true");
  const toolColors = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '.modeling-drawing-toolbar button[aria-pressed="true"]',
      ),
    ].map((b) => [
      b.getAttribute("aria-label"),
      getComputedStyle(b).backgroundColor,
    ]),
  );
  // Alpha.24: a single tool, no mode buttons; the library is the only pressed toggle.
  assert.deepEqual(
    toolColors.map(([label]) => label),
    ["Bibliothèque"],
    `only the library toggle is pressed: ${JSON.stringify(toolColors)}`,
  );
  for (const label of [
    "Sélectionner",
    "Déplacer le canevas",
    "Relier",
    "Lignes d’alignement",
  ])
    assert.equal(
      await page.getByRole("button", { name: label, exact: true }).count(),
      0,
      label,
    );
  await page.locator('[draggable="true"]').first().click();
  await page.waitForFunction(() =>
    document
      .querySelector('.modeling-summary [role="status"]')
      ?.textContent?.includes("Révision 1"),
  );
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0);
  await expect(
    page.getByRole("note").filter({ hasText: "Ce schéma est vide" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.screenshot({
    path: resolve(captures48, "edition.png"),
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  const reading = page.getByRole("toolbar", {
    name: "Outils de lecture",
    exact: true,
  });
  await reading.waitFor();
  await expect(
    reading.getByRole("button", { name: "Lecture classique", exact: true }),
  ).toHaveCount(0);
  await expect(
    reading.getByRole("button", { name: "Ajuster le schéma", exact: true }),
  ).toHaveCount(1);
  await expect(status).toContainText("Visualisation");
  await page.screenshot({
    path: resolve(captures48, "visualisation.png"),
    animations: "disabled",
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({
    path: resolve(captures48, "visualisation-sombre.png"),
    animations: "disabled",
  });
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("button", { name: "Mode édition", exact: true }).click();
  await page
    .getByRole("toolbar", { name: "Outils de l’éditeur", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Tableau RACI", exact: true }).click();
  await expect(page.locator("#process-raci")).toBeVisible();
  await page.getByRole("button", { name: "Tableau RACI", exact: true }).click();
  // BPMN elements of alpha.14, persistent and resizable palette, immersive navigation.
  const bpmnCatalog = (
    await request("/catalogs", "POST", {
      name: "Notation BPMN",
      libraryKeys: ["bpmn"],
    })
  ).id;
  const node = (id, shapeId, label, x, y, width, height) => ({
    id,
    shapeId,
    label,
    position: { x, y },
    size: { width, height },
    properties: {},
  });
  const link = (id, sourceNodeId, targetNodeId) => ({
    id,
    sourceNodeId,
    targetNodeId,
    kind: "default",
    label: "",
    properties: {},
  });
  const bpmnId = (
    await request(`/catalogs/${bpmnCatalog}/processes/import`, "POST", {
      requestId: randomUUID(),
      name: "Traitement BPMN",
      document: {
        schemaVersion: 1,
        id: randomUUID(),
        title: "Traitement BPMN",
        nodes: [
          node("start", "bpmn:start-event", "Demande reçue", 0, 208, 56, 56),
          node("task", "bpmn:task", "Vérifier le dossier", 130, 200, 140, 72),
          node("gate", "bpmn:exclusive-gateway", "Complet ?", 340, 204, 64, 64),
          node("sub", "bpmn:sub-process", "Instruire", 480, 200, 140, 72),
          node("wait", "bpmn:intermediate-event", "Attente", 700, 208, 56, 56),
          node("end", "bpmn:end-event", "Clôturé", 840, 208, 56, 56),
          node("data", "bpmn:data-object", "Dossier", 178, 40, 44, 56),
          node("store", "bpmn:data-store", "Archives", 520, 40, 60, 56),
          node(
            "note",
            "bpmn:annotation",
            "Pièces obligatoires à contrôler",
            680,
            40,
            180,
            64,
          ),
          node("group", "bpmn:group", "", 100, 170, 330, 140),
        ],
        edges: [
          link("e1", "start", "task"),
          link("e2", "task", "gate"),
          link("e3", "gate", "sub"),
          link("e4", "sub", "wait"),
          link("e5", "wait", "end"),
          link("e6", "data", "task"),
          link("e7", "sub", "store"),
          link("e8", "note", "sub"),
        ],
      },
    })
  ).id;
  await page.goto(origin + `/#modeling/${bpmnId}?mode=edit`);
  await expect(page.locator(".react-flow__node")).toHaveCount(10);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Ajuster le schéma", exact: true })
    .click();
  await page.waitForTimeout(500);
  await page.screenshot({
    path: resolve(captures48, "bpmn-schema.png"),
    animations: "disabled",
  });
  // An element inside a group stays reachable even when the group is above it in the document.
  await page
    .locator(".react-flow__node")
    .filter({ hasText: "Vérifier le dossier" })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Libellé", exact: true }),
  ).toHaveValue("Vérifier le dossier");
  await expect(
    page.getByText(/connexions? · \d+ éléments? contenus?/),
  ).toHaveCount(0);
  await expect(page.getByText("Liens Scalengi", { exact: true })).toHaveCount(
    0,
  );
  await page.screenshot({
    path: resolve(captures48, "proprietes-element.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Bibliothèque", exact: true }).click();
  const tiles = page.locator('.sd-shape-tools [draggable="true"]');
  await expect(tiles).toHaveCount(8);
  await expect(page.locator(".sd-library-name")).toHaveText("BPMN 2.0");
  const beforeAdd = (await request(`/processes/${bpmnId}/document`)).revision;
  await page
    .getByRole("button", { name: "Ajouter Tâche", exact: true })
    .click();
  await expect(tiles).toHaveCount(8);
  await expect
    .poll(async () => (await request(`/processes/${bpmnId}/document`)).revision)
    .toBe(beforeAdd + 1);
  await page
    .getByRole("button", { name: "Agrandir la bibliothèque", exact: true })
    .click();
  await expect(
    page.locator(".sd-shape-title").filter({ hasText: "Objet de données" }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures48, "bibliotheque-grande.png"),
    animations: "disabled",
  });
  await page.reload();
  await page.locator(".sd-workbench").waitFor();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Bibliothèque", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Réduire la bibliothèque", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Réduire la bibliothèque", exact: true })
    .click();
  await expect(page.locator(".sd-shape-title")).toHaveCount(0);
  await page.screenshot({
    path: resolve(captures48, "bibliotheque-compacte.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Bibliothèque", exact: true }).click();
  const navigation = page.locator("#scalengi-navigation");
  await expect(page.locator(".modeling-home img")).toBeVisible();
  await page.mouse.move(800, 500);
  await page
    .getByRole("button", { name: "Afficher la navigation", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Masquer la navigation", exact: true })
    .click();
  await expect(navigation).toBeHidden();
  await page.mouse.move(800, 500);
  await expect
    .poll(async () => (await page.locator(".workspace-main").boundingBox()).x)
    .toBe(0);
  await page.screenshot({
    path: resolve(captures48, "navigation-masquee.png"),
    animations: "disabled",
  });
  await page.mouse.move(1, 450);
  await expect(navigation).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({
    path: resolve(captures48, "navigation-revelee.png"),
    animations: "disabled",
  });
  await page.mouse.move(900, 450);
  await expect(navigation).toBeHidden();
  await page.reload();
  await page.locator(".sd-workbench").waitFor();
  await expect(navigation).toBeHidden();
  await page
    .getByRole("button", { name: "Afficher la navigation", exact: true })
    .click();
  await expect(navigation).toBeVisible();
  await page.goto(origin + "/#home");
  await expect(navigation).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/#home");
  await expect(
    page.getByRole("heading", { name: "Vos favoris" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "core-mobile.png"),
    animations: "disabled",
  });
  await page.goto(origin + `/#modeling/${process}?mode=edit`);
  await page.locator(".sd-workbench").waitFor();
  await expect(page.locator('.modeling-summary [role="status"]')).toContainText(
    "Révision 1",
  );
  await expect(page.locator('.modeling-sync[data-tone="warning"]')).toHaveCount(
    0,
  );
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve("reports/screenshots/core-edition-2", "edition-mobile.png"),
    animations: "disabled",
  });
  assert.deepEqual(calls, [], "the core edition never calls an optional API");
  assert.deepEqual(errors, []);
  console.log(
    "Core edition browser recipe passed: Inventory and Views installed with their switches (off then on), no optional extension navigation, page, editor action or API call; Modeling, RACI and versions available; mobile without horizontal scroll.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization) {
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
      await admin
        .query(
          `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
          [organization],
        )
        .catch(() => {});
  }
  await admin
    .query("DELETE FROM accounts WHERE id=$1", [user.user.id])
    .catch(() => {});
  await admin.end();
}
