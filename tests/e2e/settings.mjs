import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = ["Administratrice de recette", "Lecteur de recette"].map(
  (displayName) => ({
    user: {
      id: randomUUID(),
      email: `settings-${randomUUID()}@scalengi.invalid`,
      displayName,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }),
);
const origin = "http://127.0.0.1:8201";
const app = await createApp(
  {
    WEB_ROOT: resolve(process.env.SCALENGI_BROWSER_WEB_ROOT ?? "apps/web/dist"),
  },
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const user = users.find(
          (user) => cookie === `scalengi_session=${user.user.id}`,
        );
        if (!user) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return user;
      },
    },
  },
);
const organizations = [];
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
      name: "Paramètres de recette",
      metamodel: "enterprise",
    })
  ).id;
  organizations.push(organization);
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
    roleIds: [],
  });
  const definitions = (await request("/inventories")).inventories;
  assert.equal(definitions.length, 12);
  const application = definitions.find((d) => d.name === "Applications");
  assert(application);
  await app.listen({ host: "127.0.0.1", port: 8201 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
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
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" && /content security policy/i.test(msg.text()))
      errors.push(msg.text());
  });
  await page.goto(origin + "/#home");
  const sidebar = page.getByRole("complementary", {
    name: "Navigation Scalengi",
  });
  await expect(
    sidebar.getByRole("link", { name: "Utilisateurs", exact: true }),
  ).toHaveCount(0);
  await expect(
    sidebar.getByRole("link", { name: "Fonctions métier", exact: true }),
  ).toHaveCount(0);
  await expect(
    sidebar.getByRole("link", { name: "Catalogues", exact: true }),
  ).toHaveCount(1);
  await sidebar.getByLabel("Compte et paramètres", { exact: true }).click();
  await sidebar
    .getByRole("link", { name: "Paramètres de l’outil", exact: true })
    .click();
  const navigation = page.getByRole("navigation", {
    name: "Paramètres de l’outil",
    exact: true,
  });
  // Six tool tabs; users, roles and the audit log moved to the administration.
  await expect(navigation.getByRole("button")).toHaveCount(6);
  for (const name of ["Utilisateurs", "Rôles et fonctions", "Journal d’audit"])
    await expect(
      navigation.getByRole("button", { name, exact: true }),
    ).toHaveCount(0);
  await navigation
    .getByRole("button", { name: "Modélisation", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Aide à la modélisation", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("switch", { name: /BPMN 2\.0/ })).toBeVisible();
  const generalCaptures = resolve("reports/screenshots/settings-1");
  await mkdir(generalCaptures, { recursive: true });
  await page.screenshot({
    path: resolve(generalCaptures, "general-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await navigation
    .getByRole("button", { name: "Modules", exact: true })
    .click();
  const modules = page.getByRole("region", {
    name: "Modules de l’organisation",
    exact: true,
  });
  // Module changes are a draft until saved.
  const saveModules = async () => {
    const save = page.getByRole("button", { name: "Enregistrer", exact: true });
    await save.click();
    await expect(save).toBeHidden();
  };
  // The V1 edition has two optional modules; Modeling is always on.
  await expect(modules.getByRole("switch")).toHaveCount(2);
  await expect(
    modules.getByRole("switch", { name: "Modeling", exact: true }),
  ).toHaveCount(0);
  await expect(
    modules.getByRole("switch", { name: "Feedbacks", exact: true }),
  ).toBeChecked();
  const moduleCaptures = resolve("reports/screenshots/settings-2");
  await mkdir(moduleCaptures, { recursive: true });
  await page.screenshot({
    path: resolve(moduleCaptures, "modules-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await modules.getByRole("switch", { name: "Feedbacks", exact: true }).click();
  await expect(
    modules.getByRole("switch", { name: "Feedbacks", exact: true }),
  ).not.toBeChecked();
  await saveModules();
  await expect(
    sidebar.getByRole("link", { name: "Remontées terrain", exact: true }),
  ).toHaveCount(0);
  await page.reload();
  await expect(
    modules.getByRole("switch", { name: "Feedbacks", exact: true }),
  ).not.toBeChecked();
  await page.goto(origin + "/#feedbacks");
  await expect(
    page.getByRole("heading", { name: "Module désactivé", exact: true }),
  ).toBeVisible();
  await page.goto(origin + "/#settings/modules");
  await modules.getByRole("switch", { name: "Feedbacks", exact: true }).click();
  await saveModules();
  await expect(
    sidebar.getByRole("link", { name: "Remontées terrain", exact: true }),
  ).toBeVisible();
  await request("/preferences", "PUT", {
    theme: "dark",
    density: "comfortable",
  });
  await page.reload();
  await expect(modules).toBeVisible();
  await page.screenshot({
    path: resolve(moduleCaptures, "modules-dark.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(moduleCaptures, "modules-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await request("/preferences", "PUT", {
    theme: "light",
    density: "comfortable",
  });
  await page.reload();
  // Modeling remains usable with every optional module disabled, without optional API traffic.
  const standaloneCatalog = (
    await request("/catalogs", "POST", { name: "Modeling seul" })
  ).id;
  const standaloneProcess = (
    await request(`/catalogs/${standaloneCatalog}/processes`, "POST", {
      name: "Modeling permanent",
    })
  ).id;
  const moduleNames = ["Inventaires", "Feedbacks"];
  for (const name of moduleNames) {
    await modules.getByRole("switch", { name, exact: true }).click();
    await expect(
      modules.getByRole("switch", { name, exact: true }),
    ).not.toBeChecked();
  }
  await saveModules();
  const optionalRequests = [];
  const recordOptional = (request) => {
    const path = new URL(request.url()).pathname;
    if (
      /\/(?:variables|telemetry|feedbacks)(?:\/|$)|\/cases(?:\/|$)/.test(path)
    )
      optionalRequests.push(path);
  };
  page.on("request", recordOptional);
  await page.goto(origin + `/#modeling/${standaloneProcess}?mode=edit`);
  await page.locator(".sd-workbench").waitFor();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await expect(
    page.getByRole("button", { name: "Suivi des données", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Commenter", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: resolve(moduleCaptures, "modeling-only.png"),
    fullPage: true,
    animations: "disabled",
  });
  assert.deepEqual(optionalRequests, []);
  page.off("request", recordOptional);
  await page.goto(origin + "/#settings/modules");
  for (const name of moduleNames) {
    await modules.getByRole("switch", { name, exact: true }).click();
    await expect(
      modules.getByRole("switch", { name, exact: true }),
    ).toBeChecked();
  }
  await saveModules();
  await navigation
    .getByRole("button", { name: "Catalogues", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Créer un catalogue", exact: true })
    .click();
  const creation = page.getByRole("complementary", {
    name: "Nouveau catalogue",
    exact: true,
  });
  await creation
    .getByLabel("Nom", { exact: true })
    .fill("Catalogue administré");
  await creation.getByRole("button", { name: "Créer", exact: true }).click();
  await expect(creation).toHaveCount(0);
  await page.getByRole("button", { name: /^Catalogue administré/ }).click();
  assert.match(page.url(), /#settings\/catalogs\/[0-9a-f-]+$/);
  // The catalog opens in the panel on the right, beside the full-width list.
  const catalogPanel = page.getByRole("complementary", {
    name: "Catalogue administré",
    exact: true,
  });
  await expect(catalogPanel).toBeVisible();
  await expect(
    page.getByRole("grid", {
      name: "Catalogues accessibles dans l’organisation",
    }),
  ).toBeVisible();
  const pageCaptures = resolve("reports/screenshots/settings-3");
  await mkdir(pageCaptures, { recursive: true });
  await page.screenshot({
    path: resolve(pageCaptures, "catalogue-panneau-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await catalogPanel
    .getByRole("button", { name: "Fermer Catalogue administré", exact: true })
    .click();
  await expect(catalogPanel).toHaveCount(0);
  assert.match(page.url(), /#settings\/catalogs$/);
  // The administration is a separate area, opened from the account menu.
  await sidebar.getByLabel("Compte et paramètres", { exact: true }).click();
  await sidebar
    .getByRole("link", { name: "Administration", exact: true })
    .click();
  const administration = page.getByRole("navigation", {
    name: "Administration",
    exact: true,
  });
  await expect(
    page.getByRole("heading", {
      name: "Membres de l’organisation",
      exact: true,
    }),
  ).toBeVisible();
  await administration
    .getByRole("button", { name: "Rôles d’accès", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Rôles d’accès", exact: true }),
  ).toBeVisible();
  // A function is created in the panel on the right, never in a dialog.
  await administration
    .getByRole("button", { name: "Fonctions", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Créer une fonction", exact: true })
    .first()
    .click();
  const rolePanel = page.getByRole("complementary", {
    name: "Créer une fonction",
    exact: true,
  });
  await rolePanel.getByLabel("Nom", { exact: true }).fill("Architecte");
  await rolePanel
    .getByRole("button", { name: "Créer une fonction", exact: true })
    .click();
  await expect(
    page.getByRole("complementary", {
      name: "Modifier · Architecte",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto(origin + "/#settings/metamodel");
  const settings = page.getByRole("region", {
    name: "Métamodèle",
    exact: true,
  });
  await expect(settings.getByRole("status")).toHaveText(
    "12 types · 40 relations",
  );
  const canvas = page.locator(".settings-metamodel-canvas");
  await expect(canvas.locator(".react-flow__node-metamodelObject")).toHaveCount(
    12,
  );
  await canvas
    .getByRole("button", { name: "Afficher toutes les relations", exact: true })
    .click();
  await expect(canvas.locator(".react-flow__edge")).toHaveCount(40);
  // Layers sit in a compact menu above the canvas; hiding one removes its types.
  await canvas.locator("summary").filter({ hasText: "Couches" }).click();
  const layerButton = canvas.locator(".metamodel-layer-filters button").first();
  await expect(layerButton).toBeVisible();
  await layerButton.click();
  await expect(canvas.locator(".react-flow__node-metamodelObject")).toHaveCount(
    9,
  );
  await layerButton.click();
  await expect(canvas.locator(".react-flow__node-metamodelObject")).toHaveCount(
    12,
  );
  await canvas.locator("summary").filter({ hasText: "Couches" }).click();
  // A click on a type opens it in the panel on the right, never inside the canvas.
  await expect(canvas.locator(".metamodel-detail")).toHaveCount(0);
  await canvas
    .locator(".react-flow__node-metamodelObject")
    .filter({ hasText: /^.*Applications/ })
    .first()
    .click({ position: { x: 14, y: 10 } });
  const attrs = settings.getByRole("complementary", {
    name: "Attributs et relations : Applications",
    exact: true,
  });
  await expect(attrs).toBeVisible();
  assert.match(page.url(), new RegExp(`typeId=${application.id}`));
  await expect(canvas.locator(".metamodel-detail")).toHaveCount(0);
  await attrs.getByRole("button", { name: /^Attributs/ }).click();
  await expect(attrs).toContainText("Criticité métier");
  await expect(attrs).toContainText("Adéquation fonctionnelle");
  await attrs.getByRole("button", { name: /^Relations/ }).click();
  await expect(attrs).toContainText("S’appuie sur les composants IT");
  const metamodelCaptures = resolve("reports/screenshots/settings-3");
  await mkdir(metamodelCaptures, { recursive: true });
  await page.screenshot({
    path: resolve(metamodelCaptures, "metamodele-panneau-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await attrs
    .getByRole("button", { name: "Modifier le type", exact: true })
    .click();
  const editor = settings.getByRole("complementary", {
    name: "Modifier le type",
    exact: true,
  });
  await expect(editor.getByRole("list").first()).toBeVisible();
  await expect(
    editor.getByLabel("Nom de l’attribut 1", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(metamodelCaptures, "metamodele-edition-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await editor
    .getByLabel("Description", { exact: true })
    .fill("Applications métier de notre organisation");
  await editor
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect(attrs).toContainText(
    "Applications métier de notre organisation",
  );
  await attrs
    .getByRole("button", {
      name: "Fermer Attributs et relations : Applications",
      exact: true,
    })
    .click();
  await expect(attrs).toHaveCount(0);
  await settings
    .getByRole("button", { name: "Types et relations", exact: true })
    .click();
  await expect(
    settings.getByRole("grid", { name: "Types du métamodèle", exact: true }),
  ).toBeVisible();
  await expect(
    settings.getByRole("button", {
      name: "Exporter le référentiel",
      exact: true,
    }),
  ).toBeVisible();
  await settings
    .getByRole("button", { name: "Vue d’ensemble", exact: true })
    .click();
  // The map is populated by the schema, even with no business objects.
  assert.equal(
    (await request(`/inventories/${application.id}/objects`)).total,
    0,
  );
  const captures = resolve("reports/screenshots/settings-4");
  await mkdir(captures, { recursive: true });
  await page.screenshot({
    path: resolve(captures, "metamodel-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  // Existing links are still usable and resolve to the grouped settings area.
  await page.goto(origin + "/#catalogs");
  await expect(
    navigation.getByRole("button", { name: "Catalogues", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  assert.match(page.url(), /#settings\/catalogs$/);
  await page.goto(origin + "/#settings/members");
  await expect(page).toHaveURL(/#admin\/members$/);
  await page.goto(origin + "/#settings/roles");
  await expect(page).toHaveURL(/#admin\/access-roles$/);
  // Existing organisations may inspect the proposed model and explicitly add it.
  organization = (
    await request("/organizations", "POST", {
      name: "Référentiel à initialiser",
      metamodel: "empty",
    })
  ).id;
  organizations.push(organization);
  await page.reload();
  await page
    .getByRole("button", { name: "Changer d’organisation", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Organisations", exact: true })
    .getByRole("option", { name: /Référentiel à initialiser/ })
    .click();
  await page.goto(origin + "/#settings/metamodel");
  await expect(settings.getByRole("status")).toContainText("Modèle proposé");
  await expect(canvas.locator(".react-flow__node-metamodelObject")).toHaveCount(
    12,
  );
  await settings
    .getByRole("button", { name: "Ajouter le modèle initial", exact: true })
    .click();
  await expect(settings.getByRole("status")).toHaveText(
    "12 types · 40 relations",
  );
  await expect(
    settings.getByRole("button", {
      name: "Ajouter le modèle initial",
      exact: true,
    }),
  ).toHaveCount(0);
  await request("/preferences", "PUT", {
    theme: "dark",
    density: "comfortable",
  });
  await page.reload();
  await expect(canvas.locator(".react-flow__node-metamodelObject")).toHaveCount(
    12,
  );
  await page.screenshot({
    path: resolve(captures, "metamodel-dark.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await expect(
    navigation.getByRole("button", { name: "Métamodèle", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect
    .poll(async () =>
      canvas
        .locator(".react-flow__node-metamodelObject")
        .evaluateAll((nodes) => {
          const area = document
            .querySelector(".settings-metamodel-canvas")
            .getBoundingClientRect();
          return nodes.some((node) => {
            const rect = node.getBoundingClientRect();
            return (
              rect.right > area.left &&
              rect.left < area.right &&
              rect.bottom > area.top &&
              rect.top < area.bottom
            );
          });
        }),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "metamodel-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.goto(origin + "/#admin/members");
  await expect(
    page.getByRole("heading", {
      name: "Membres de l’organisation",
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "users-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  // Read-only member cannot reveal administration by typing a settings URL.
  const reader = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  await reader.addCookies([
    {
      name: "scalengi_session",
      value: users[1].user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const readerPage = await reader.newPage();
  await readerPage.goto(origin + "/#settings/metamodel");
  await expect(
    readerPage.getByText("Votre rôle d’accès n’ouvre pas cette rubrique.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    readerPage.getByRole("button", { name: "Créer un type", exact: true }),
  ).toHaveCount(0);
  await reader.close();
  assert.deepEqual(errors, []);
  console.log(
    "Settings browser passed: tool settings and administration areas, six tool sections with modeling and modules tabs and saved module toggles, catalog administration, users/roles/functions in the administration with inline function creation, complete native twelve-type/four-layer/forty-relation schema without objects, attributes and editing, portable format controls, explicit existing-organisation install, legacy links, member restriction, light/dark/mobile.",
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  for (const table of [
    "saved_reports",
    "inventory_relations",
    "inventory_relation_types",
    "inventory_objects",
    "inventory_definitions",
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
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=ANY($1::uuid[])`,
      [organizations],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
}
