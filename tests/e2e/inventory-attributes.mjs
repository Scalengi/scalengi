import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// ADR 0040: typed fields per attribute type, attribute groups as collapsible
// sections, a save bar shown only with unsaved changes, read-only values for a viewer and
// the groups managed in the metamodel type panel.
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = ["Responsable du référentiel", "Lecteur du référentiel"].map(
  (displayName) => ({
    user: {
      id: randomUUID(),
      email: `fields-${randomUUID()}@scalengi.invalid`,
      displayName,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }),
);
const [owner, viewer] = users;
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8225);
const origin = `http://127.0.0.1:${port}`;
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
let organization, browser;
async function request(path, method = "GET", payload, user = owner) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const captures = resolve("reports/screenshots/inventory-attributes");
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Champs typés",
      metamodel: "empty",
    })
  ).id;
  const { roles } = await request("/access-roles");
  await request("/members", "POST", {
    email: viewer.user.email,
    role: "member",
    accessRoleId: roles.find((r) => r.systemKey === "viewer").id,
    roleIds: [],
  });
  const people = randomUUID(),
    apps = randomUUID(),
    general = randomUUID(),
    life = randomUUID();
  const active = randomUUID(),
    retired = randomUUID(),
    hr = randomUUID(),
    finance = randomUUID();
  const attr = (key, label, type, extra = {}) => ({
    id: randomUUID(),
    key,
    label,
    type,
    required: key === "title",
    ...extra,
  });
  await request(`/inventories/${people}`, "PUT", {
    definition: {
      id: people,
      name: "Responsables",
      description: "",
      icon: "users",
      color: "#7c3aed",
      attributes: [attr("title", "Nom", "text")],
    },
    expectedVersion: null,
  });
  const persons = {};
  for (const name of ["Alice Martin", "Bruno Petit"]) {
    const id = randomUUID();
    await request(`/inventories/${people}/objects/${id}`, "PUT", {
      values: { title: name },
      expectedVersion: null,
    });
    persons[name] = id;
  }
  await request(`/inventories/${apps}`, "PUT", {
    definition: {
      id: apps,
      name: "Applications",
      description: "",
      icon: "boxes",
      color: "#2563eb",
      attributeGroups: [
        { id: general, label: "Général" },
        { id: life, label: "Cycle de vie" },
      ],
      attributes: [
        attr("title", "Nom", "text", { groupId: general }),
        attr("summary", "Description", "long_text", { groupId: general }),
        attr("site", "Site web", "url", { groupId: general }),
        attr("owner", "Responsable", "relation", {
          relationInventoryId: people,
          relationCardinality: "single",
          groupId: general,
        }),
        attr("status", "Statut", "choice", {
          choiceCardinality: "single",
          options: [
            { id: active, label: "Actif" },
            { id: retired, label: "Retiré" },
          ],
          groupId: life,
        }),
        attr("since", "Mise en service", "date", { groupId: life }),
        attr("critical", "Critique", "boolean", { groupId: life }),
        attr("tags", "Domaines", "choice", {
          choiceCardinality: "multiple",
          options: [
            { id: hr, label: "RH" },
            { id: finance, label: "Finance" },
          ],
        }),
        attr("cost", "Coût annuel", "number"),
      ],
    },
    expectedVersion: null,
  });
  const crm = randomUUID();
  await request(`/inventories/${apps}/objects/${crm}`, "PUT", {
    values: {
      title: "CRM",
      summary: "Gestion de la relation client.",
      site: "https://crm.example.com",
      owner: persons["Bruno Petit"],
      status: active,
      since: "2024-03-15",
      critical: true,
      tags: [hr],
      cost: 84000,
    },
    expectedVersion: null,
  });
  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (
    user,
    viewport = { width: 1440, height: 960 },
    colorScheme = "light",
  ) => {
    const context = await browser.newContext({ viewport, colorScheme });
    await context.addCookies([
      {
        name: "scalengi_session",
        value: user.user.id,
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  };

  // The object sheet: groups as sections, typed fields, no save bar until a change.
  const page = await open(owner);
  await page.goto(`${origin}/#inventory/${apps}/${crm}`);
  const sheet = page.locator(".object-form");
  await expect(sheet.getByRole("heading", { name: "CRM" })).toBeVisible();
  for (const name of ["Général", "Cycle de vie", "Autres attributs"])
    await expect(
      sheet.getByRole("button", { name: new RegExp(`^${name}`) }),
    ).toHaveAttribute("aria-expanded", "true");
  await expect(sheet.getByRole("textbox", { name: "Nom" })).toHaveValue("CRM");
  await expect(sheet.getByRole("switch", { name: "Critique" })).toBeChecked();
  await expect(
    sheet.getByRole("link", { name: "Ouvrir le lien" }),
  ).toHaveAttribute("href", "https://crm.example.com");
  await expect(sheet.getByText("Bruno Petit")).toBeVisible();
  await expect(sheet.locator(".typed-field-date")).toContainText("15");
  await expect(sheet.getByRole("button", { name: /Statut/ })).toContainText(
    "Actif",
  );
  await expect(sheet.locator(".object-save-bar")).toHaveCount(0);
  await expect(
    page.locator(".data-grid").getByText("CRM", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "fiche-objet.png"),
    animations: "disabled",
  });

  // A change shows the bar; Annuler restores the stored values and hides it.
  await sheet.getByRole("textbox", { name: "Nom" }).fill("CRM Client");
  await expect(sheet.locator(".object-save-bar")).toContainText(
    "Modifications non enregistrées",
  );
  await expect(page.locator(".object-form[data-dirty]")).toHaveCount(1);
  await page.screenshot({
    path: resolve(captures, "barre-enregistrement.png"),
    animations: "disabled",
  });
  await sheet
    .locator(".object-save-bar")
    .getByRole("button", { name: "Annuler", exact: true })
    .click();
  await expect(sheet.getByRole("textbox", { name: "Nom" })).toHaveValue("CRM");
  await expect(sheet.locator(".object-save-bar")).toHaveCount(0);

  // Typed edits: choice, multiple choice, switch, date from the calendar, relation search.
  await sheet.getByRole("button", { name: /Statut/ }).click();
  await page.getByRole("option", { name: "Retiré" }).click();
  await expect(sheet.getByRole("button", { name: /Statut/ })).toContainText(
    "Retiré",
  );
  await sheet.getByRole("button", { name: /Domaines/ }).click();
  await page.getByRole("option", { name: "Finance" }).click();
  await page.keyboard.press("Escape");
  await expect(sheet.getByRole("button", { name: /Domaines/ })).toContainText(
    "Finance",
  );
  await sheet
    .locator(".typed-field-switch", { hasText: "Critique" })
    .locator(".typed-switch")
    .click();
  await expect(
    sheet.getByRole("switch", { name: "Critique" }),
  ).not.toBeChecked();
  await sheet.getByRole("button", { name: "Choisir une date" }).click();
  const calendar = page.getByRole("dialog");
  await expect(calendar.getByRole("grid")).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "calendrier.png"),
    animations: "disabled",
  });
  await calendar.getByRole("gridcell").getByText("20", { exact: true }).click();
  await expect(sheet.locator(".typed-field-date")).toContainText("20");
  await sheet.getByRole("button", { name: "Retirer Bruno Petit" }).click();
  const search = sheet.getByRole("combobox", { name: /Responsable/ });
  await search.fill("Ali");
  await page.getByRole("option", { name: "Alice Martin" }).click();
  await expect(sheet.getByText("Alice Martin")).toBeVisible();
  await sheet.getByLabel("Coût annuel", { exact: true }).fill("90000");
  await sheet
    .locator(".object-save-bar")
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect(sheet).toHaveCount(0);
  const stored = await request(`/inventories/${apps}/objects/${crm}`);
  assert.equal(stored.values.status, retired);
  assert.deepEqual([...stored.values.tags].sort(), [hr, finance].sort());
  assert.equal(stored.values.critical, false);
  assert.match(stored.values.since, /^2024-03-20$/);
  assert.equal(stored.values.owner, persons["Alice Martin"]);
  assert.equal(stored.values.cost, 90000);

  // A collapsed section keeps its fields out of sight.
  await page.goto(`${origin}/#inventory/${apps}/${crm}`);
  await page
    .locator(".object-form")
    .getByRole("button", { name: /^Cycle de vie/ })
    .click();
  await expect(
    page.locator(".object-form").getByRole("switch", { name: "Critique" }),
  ).toBeHidden();

  // Dark theme capture of the sheet.
  const dark = await open(owner, { width: 1440, height: 960 }, "dark");
  await dark.goto(`${origin}/#inventory/${apps}/${crm}`);
  await expect(
    dark.locator(".object-form").getByRole("heading", { name: "CRM" }),
  ).toBeVisible();
  await expect(
    dark.locator(".object-form").getByText("Alice Martin"),
  ).toBeVisible();
  await expect(
    dark.locator(".data-grid").getByText("CRM", { exact: true }),
  ).toBeVisible();
  await dark.screenshot({
    path: resolve(captures, "fiche-objet-sombre.png"),
    animations: "disabled",
  });

  // A viewer reads typed values: chips, a date in words, a link; no field and no bar.
  const reader = await open(viewer);
  await reader.goto(`${origin}/#inventory/${apps}/${crm}`);
  const readOnly = reader.locator(".object-form");
  await expect(readOnly.getByText("Retiré")).toBeVisible();
  await expect(readOnly.getByText("Alice Martin")).toBeVisible();
  await expect(
    reader.locator(".data-grid").getByText("CRM", { exact: true }),
  ).toBeVisible();
  await expect(readOnly.getByText("20 mars 2024")).toBeVisible();
  await expect(
    readOnly.getByRole("link", { name: "https://crm.example.com" }),
  ).toBeVisible();
  await expect(readOnly.getByRole("textbox")).toHaveCount(0);
  await expect(readOnly.locator(".object-save-bar")).toHaveCount(0);
  await reader.screenshot({
    path: resolve(captures, "lecture-seule.png"),
    animations: "disabled",
  });

  // The list shows labels, dates and links; a choice filters by its options.
  await page.goto(`${origin}/#inventory/${apps}`);
  const grid = page.locator(".data-grid");
  await expect(grid.getByText("CRM", { exact: true })).toBeVisible();
  // Default columns: the first attributes, where the link opens. Relations follow the
  // attributes; the chosen column shows the title of the linked object.
  await expect(
    grid.getByRole("link", { name: "https://crm.example.com" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Colonnes", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Colonnes" })
    .getByRole("checkbox", { name: /^Responsable/ })
    .click();
  await page.keyboard.press("Escape");
  await expect(grid.getByText("Alice Martin", { exact: true })).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "liste.png"),
    animations: "disabled",
  });

  // Metamodel: the type panel lists attributes by group; the form manages the groups.
  await page.goto(`${origin}/#settings/metamodel`);
  await page
    .getByRole("button", { name: "Liste", exact: true })
    .click()
    .catch(() => {});
  await page.getByText("Applications", { exact: true }).first().click();
  const panel = page.locator(".metamodel-panel");
  await panel.getByRole("button", { name: /^Attributs/ }).click();
  await expect(
    panel.getByRole("heading", { name: "Cycle de vie" }),
  ).toBeVisible();
  await expect(panel.getByText("Actif, Retiré")).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "metamodele-groupes.png"),
    animations: "disabled",
  });
  await panel.getByRole("button", { name: "Modifier le type" }).click();
  const form = page.locator(".metamodel-form-panel");
  await expect(
    form.getByRole("heading", { name: "Groupes d’attributs" }),
  ).toBeVisible();
  await expect(
    form.getByRole("textbox", { name: "Nom du groupe 2" }),
  ).toHaveValue("Cycle de vie");
  await form.getByRole("button", { name: "Ajouter un groupe" }).click();
  await form.getByRole("textbox", { name: "Nom du groupe 3" }).fill("Coûts");
  await form
    .getByRole("combobox", { name: "Groupe de l’attribut 8" })
    .selectOption({ label: "Coûts" });
  await page.screenshot({
    path: resolve(captures, "metamodele-formulaire.png"),
    animations: "disabled",
    fullPage: false,
  });
  await form.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(form).toHaveCount(0);
  const saved = (await request("/inventories")).inventories.find(
    (d) => d.id === apps,
  );
  assert.equal(saved.attributeGroups.length, 3);
  assert.equal(
    saved.attributes.find((a) => a.key === "cost").groupId,
    saved.attributeGroups[2].id,
  );

  assert.deepEqual(errors, []);
  console.log("browser recipe passed");
} finally {
  await browser?.close();
  await app.close();
  if (organization)
    for (const table of [
      "saved_list_views",
      "inventory_relations",
      "inventory_relation_types",
      "inventory_objects",
      "inventory_definitions",
      "audit_events",
      "memberships",
      "organizations",
    ])
      await admin
        .query(
          `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
          [organization],
        )
        .catch(() => {});
  await admin
    .query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
      users.map((u) => u.user.id),
    ])
    .catch(() => {});
  await admin.end();
  await database.close();
}
