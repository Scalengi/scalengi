import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// ADR 0034: inventory list with server filters and sort, columns, saved views,
// editing in place (conflict and failure keep the draft, server order after a save), bulk changes, progressive loading and a read-only viewer.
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
      email: `list-${randomUUID()}@scalengi.invalid`,
      displayName,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }),
);
const [owner, viewer] = users;
const origin = "http://127.0.0.1:8211";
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
const captures = resolve("reports/screenshots/inventory-list-1");
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Listes de recette",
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
    apps = randomUUID();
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
  const persons = [];
  for (const name of ["Alice Martin", "Bruno Petit"]) {
    const id = randomUUID();
    await request(`/inventories/${people}/objects/${id}`, "PUT", {
      values: { title: name },
      expectedVersion: null,
    });
    persons.push(id);
  }
  await request(`/inventories/${apps}`, "PUT", {
    definition: {
      id: apps,
      name: "Applications",
      description: "",
      icon: "boxes",
      color: "#2563eb",
      attributes: [
        attr("title", "Titre", "text"),
        attr("cost", "Coût", "number"),
        attr("critical", "Critique", "boolean"),
        attr("owner", "Responsable", "relation", {
          relationInventoryId: people,
          relationCardinality: "single",
        }),
      ],
    },
    expectedVersion: null,
  });
  // 60 objects: more than one page of 50, to load the rest while scrolling.
  for (let n = 1; n <= 60; n += 1)
    await request(`/inventories/${apps}/objects/${randomUUID()}`, "PUT", {
      values: {
        title: `Application ${String(n).padStart(2, "0")}`,
        cost: n * 10,
        critical: n % 3 === 0,
        owner: persons[n % 2],
      },
      expectedVersion: null,
    });
  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port: 8211 });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (user, viewport = { width: 1440, height: 900 }) => {
    const context = await browser.newContext({ viewport });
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
  const page = await open(owner);
  await page.goto(`${origin}/#inventory/${apps}`);
  await expect(
    page.getByRole("heading", { name: "Inventaires", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Changer d’inventaire", exact: true }),
  ).toContainText("Applications");
  await expect(
    page.getByRole("status").filter({ hasText: "60 objets" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Nouvel objet", exact: true }),
  ).toBeVisible();
  const table = page.getByRole("grid", { name: "Applications" });
  // Rows are placed by the grid: their visual order is their aria-rowindex (1 is the header).
  const rowAt = (n) => table.locator(`[role="row"][aria-rowindex="${n + 1}"]`);
  await expect(
    table.getByRole("gridcell", { name: /^Application \d+$/ }).first(),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "liste-clair.png"),
    animations: "disabled",
  });

  // Sort on the server: ascending cost, then descending.
  const costHeader = table.getByRole("columnheader", { name: "Coût" });
  await costHeader.getByText("Coût", { exact: true }).click();
  await expect(costHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(rowAt(1)).toContainText("Application 01");
  await costHeader.getByText("Coût", { exact: true }).click();
  await expect(costHeader).toHaveAttribute("aria-sort", "descending");
  await expect(rowAt(1)).toContainText("Application 60");

  // Pages of the whole sorted list: the last page holds the lowest cost.
  await expect(page.getByText("1 à 20 de 60", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Aller à la dernière page", exact: true })
    .click();
  await expect(
    table.getByRole("gridcell", { name: "Application 01", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Aller à la première page", exact: true })
    .click();
  await expect(rowAt(1)).toContainText("Application 60");

  // A filter chip, combined with the sort, in the URL.
  await page.getByRole("button", { name: "Filtres", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Ajouter un filtre" });
  await editor
    .getByRole("combobox", { name: /^Champ/ })
    .selectOption({ label: "Critique" });
  await editor
    .getByRole("combobox", { name: /^Valeur/ })
    .selectOption({ label: "Oui" });
  await editor.getByRole("button", { name: "Appliquer", exact: true }).click();
  await expect(
    page.getByRole("group", { name: "Filtres" }).getByText("Critique est Oui"),
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "20 objets" }),
  ).toBeVisible();
  // A relation filter picks objects of the target inventory by search.
  await page
    .getByRole("button", { name: "Ajouter un filtre", exact: true })
    .click();
  await editor
    .getByRole("combobox", { name: /^Champ/ })
    .selectOption({ label: "Responsable" });
  await editor.getByRole("searchbox").fill("Alice");
  await editor.getByRole("checkbox", { name: "Alice Martin" }).check();
  await editor.getByRole("button", { name: "Appliquer", exact: true }).click();
  await expect(
    page
      .getByRole("group", { name: "Filtres" })
      .getByText("Responsable inclut Alice Martin"),
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "10 objets" }),
  ).toBeVisible();
  assert.match(page.url(), /\?l=/);

  // Columns: add the update date, then save the list as a shared view.
  await page.getByRole("button", { name: "Colonnes", exact: true }).click();
  // The list state goes through the URL: the box is checked one hash change later.
  const updated = page
    .getByRole("dialog", { name: "Colonnes" })
    .getByRole("checkbox", { name: "Mis à jour" });
  await updated.click();
  await expect(updated).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(
    table.getByRole("columnheader", { name: "Mis à jour" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Enregistrer la vue sous…", exact: true })
    .click();
  const save = page.getByRole("dialog", { name: "Enregistrer la vue sous…" });
  await save.getByLabel("Nom de la vue").fill("Critiques d’Alice");
  await save
    .getByRole("checkbox", { name: "Partager avec l’organisation" })
    .check();
  await save.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "Vue de liste" }),
  ).toHaveValue(/[0-9a-f-]{36}/);
  const views = (await request(`/inventories/${apps}/list-views`)).views;
  assert.equal(views.length, 1);
  assert.equal(views[0].visibility, "organization");
  assert.deepEqual(views[0].settings.columns.includes("updatedAt"), true);

  // The state survives a reload: it lives in the URL.
  await page.reload();
  await expect(
    page.getByRole("group", { name: "Filtres" }).getByText("Critique est Oui"),
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "10 objets" }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "liste-filtres.png"),
    animations: "disabled",
  });

  // Editing in place writes the stored object with its version.
  const firstRow = rowAt(1);
  const name = (await firstRow.getByRole("gridcell").nth(1).innerText()).trim();
  await firstRow
    .getByRole("gridcell")
    .nth(2)
    .locator(".cell-editable")
    .dblclick();
  const input = firstRow.getByRole("spinbutton", { name: "Coût" });
  await input.fill("1234");
  await input.press("Enter");
  await expect(
    table
      .getByRole("row")
      .filter({ hasText: name })
      .getByRole("gridcell", { name: "1 234" }),
  ).toBeVisible();
  const stored = (
    await request(`/inventories/${apps}/objects/query`, "POST", {
      filters: [{ field: "title", op: "equals", value: name }],
    })
  ).items[0];
  assert.equal(stored.values.cost, 1234);
  // After a save the server order applies again (descending cost here).
  const edited = table.getByRole("row").filter({ hasText: name });
  await edited
    .getByRole("gridcell")
    .nth(2)
    .locator(".cell-editable")
    .dblclick();
  await edited.getByRole("spinbutton", { name: "Coût" }).fill("1");
  await edited.getByRole("spinbutton", { name: "Coût" }).press("Enter");
  await expect(rowAt(1)).not.toContainText(name);
  await expect(rowAt(10)).toContainText(name);
  // A conflict keeps the draft, says why and shows the current value.
  const second = (
    await rowAt(1).getByRole("gridcell").nth(1).innerText()
  ).trim();
  const secondRow = table.getByRole("row").filter({ hasText: second });
  const target = (
    await request(`/inventories/${apps}/objects/query`, "POST", {
      filters: [{ field: "title", op: "equals", value: second }],
    })
  ).items[0];
  await secondRow
    .getByRole("gridcell")
    .nth(2)
    .locator(".cell-editable")
    .dblclick();
  const draft = secondRow.getByRole("spinbutton", { name: "Coût" });
  // The same click opens the object beside the list; the editor stays open.
  await expect(
    page.getByRole("heading", { name: second, exact: true }),
  ).toBeVisible();
  await expect(draft).toBeVisible();
  await request(`/inventories/${apps}/objects/${target.id}`, "PUT", {
    values: { ...target.values, cost: 4321 },
    expectedVersion: target.version,
  });
  await draft.fill("777");
  await draft.press("Enter");
  await expect(secondRow.getByRole("alert")).toContainText(
    "Cet objet a changé ailleurs",
  );
  await expect(draft).toHaveValue("777");
  await expect(draft).toHaveAttribute("aria-invalid", "true");
  await draft.press("Enter");
  await expect(table.getByRole("spinbutton", { name: "Coût" })).toHaveCount(0);
  await expect(table.getByRole("alert")).toHaveCount(0);
  await expect(
    table.getByRole("gridcell", { name: "777", exact: true }),
  ).toBeVisible();
  // A server failure keeps the draft too; Escape gives up and keeps the stored value.
  await page.route(
    `**/api/v1/inventories/${apps}/objects/${target.id}`,
    (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ error: "UNAVAILABLE" }),
          })
        : route.fallback(),
  );
  const row777 = table.getByRole("row").filter({ hasText: second });
  await row777
    .getByRole("gridcell")
    .nth(2)
    .locator(".cell-editable")
    .dblclick();
  const failing = row777.getByRole("spinbutton", { name: "Coût" });
  await failing.fill("888");
  await failing.press("Enter");
  await expect(row777.getByRole("alert")).toBeVisible();
  await expect(failing).toHaveValue("888");
  await failing.press("Escape");
  await expect(
    row777.getByRole("gridcell", { name: "777", exact: true }),
  ).toBeVisible();
  await page.unroute(`**/api/v1/inventories/${apps}/objects/${target.id}`);
  assert.equal(
    (await request(`/inventories/${apps}/objects/${target.id}`)).values.cost,
    777,
  );

  // Bulk change on two selected rows, all or nothing on the server.
  await rowAt(1).getByRole("checkbox").check();
  await rowAt(2).getByRole("checkbox").check();
  const bulk = page.getByRole("region", { name: "Sélection" });
  await expect(bulk).toContainText("2 sélectionnés");
  await page.screenshot({
    path: resolve(captures, "liste-selection.png"),
    animations: "disabled",
  });
  await bulk
    .getByRole("button", { name: "Modifier un champ", exact: true })
    .click();
  const setField = page.getByRole("dialog", { name: "Modifier un champ" });
  await setField
    .getByRole("combobox", { name: /^Champ/ })
    .selectOption({ label: "Coût" });
  await setField.getByRole("spinbutton", { name: /^Valeur/ }).fill("5");
  await setField
    .getByRole("button", { name: "Appliquer", exact: true })
    .click();
  await expect(bulk).toHaveCount(0);
  const five = await request(`/inventories/${apps}/objects/query`, "POST", {
    filters: [{ field: "cost", op: "eq", value: 5 }],
  });
  assert.equal(five.total, 2);

  // Dark theme and phone width keep the list usable.
  await page.emulateMedia({ colorScheme: "dark" });
  await request("/preferences", "PUT", {
    theme: "dark",
    density: "comfortable",
  });
  await page.reload();
  await expect(
    table.getByRole("gridcell", { name: /^Application \d+$/ }).first(),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "liste-sombre.png"),
    animations: "disabled",
  });
  await request("/preferences", "PUT", {
    theme: "light",
    density: "comfortable",
  });
  const phone = await open(owner, { width: 390, height: 844 });
  await phone.goto(`${origin}/#inventory/${apps}`);
  await expect(
    phone
      .getByRole("grid", { name: "Applications" })
      .getByRole("gridcell", { name: /^Application \d+$/ })
      .first(),
  ).toBeVisible();
  assert.equal(
    await phone.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await phone.screenshot({
    path: resolve(captures, "liste-mobile.png"),
    animations: "disabled",
  });

  // A viewer filters and opens the shared view, without creating or editing.
  const reader = await open(viewer);
  await reader.goto(`${origin}/#inventory/${apps}`);
  await expect(
    reader.getByRole("status").filter({ hasText: "60 objets" }),
  ).toBeVisible();
  await expect(
    reader.getByRole("button", { name: "Nouvel objet", exact: true }),
  ).toHaveCount(0);
  await reader
    .getByRole("combobox", { name: "Vue de liste" })
    .selectOption({ label: "Critiques d’Alice" });
  await expect(
    reader.getByRole("status").filter({ hasText: "10 objets" }),
  ).toBeVisible();
  await expect(reader.locator(".cell-editable")).toHaveCount(0);
  await expect(
    reader.getByRole("button", {
      name: "Enregistrer la vue sous…",
      exact: true,
    }),
  ).toBeVisible();

  // The owner restricts Applications from the type's Access tab; the viewer no longer sees it.
  await page.goto(`${origin}/#settings/metamodel?typeId=${apps}`);
  const panel = page.locator(".metamodel-panel");
  await panel.getByRole("button", { name: /^Accès/ }).click();
  // "Links only" closes the list to the viewer, and says so to the owner.
  const access = (name) => panel.getByRole("radio", { name });
  await expect(access(/Selon le rôle d’accès/)).toBeChecked();
  await access(/Objets liés seulement/).check();
  await expect(access(/Objets liés seulement/)).toBeEnabled();
  await page.screenshot({
    path: resolve("reports/screenshots", "inventaire-objets-lies.png"),
    animations: "disabled",
  });
  await reader.goto(`${origin}/#inventory/${apps}`);
  await reader.reload();
  await expect(
    reader.getByText("Inventaire indisponible", { exact: true }),
  ).toBeVisible();
  await access(/Réservé à certaines personnes/).check();
  await expect(access(/Réservé à certaines personnes/)).toBeEnabled();
  await mkdir(resolve("reports/screenshots/inventory-list-2"), {
    recursive: true,
  });
  await page.screenshot({
    path: resolve(
      "reports/screenshots/inventory-list-2",
      "acces-inventaire.png",
    ),
    animations: "disabled",
  });
  await reader.goto(`${origin}/#inventory/${apps}`);
  await reader.reload();
  await expect(
    reader.getByText("Inventaire indisponible", { exact: true }),
  ).toBeVisible();
  // Shared read-only with the viewer: visible again, with the badge, still without editing.
  await panel
    .getByLabel("Personne ou fonction")
    .selectOption({ label: "Lecteur du référentiel" });
  await panel.getByRole("button", { name: "Accorder l’accès" }).click();
  await expect(
    panel.getByText("Lecteur du référentiel · Lecture"),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(
      "reports/screenshots/inventory-list-2",
      "acces-inventaire-partage.png",
    ),
    animations: "disabled",
  });
  await reader.goto(`${origin}/#inventory/${apps}`);
  await reader.reload();
  await expect(
    reader.getByText("Accès restreint", { exact: true }),
  ).toBeVisible();
  await expect(
    reader.getByRole("button", { name: "Nouvel objet", exact: true }),
  ).toHaveCount(0);
  await reader.screenshot({
    path: resolve(
      "reports/screenshots/inventory-list-2",
      "inventaire-restreint-lecteur.png",
    ),
    animations: "disabled",
  });

  assert.deepEqual(errors, []);
  console.log(
    "Inventory list browser passed: server sort and filters (boolean, relation), pages, columns, shared saved view, URL state after reload, editing in place (conflict and failure keep the draft, server order after a save), bulk change, dark and phone widths, read-only viewer, per-inventory access (restrict, share read-only, badge).",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "inventory_permissions",
      "inventory_list_views",
      "saved_reports",
      "inventory_relations",
      "inventory_relation_types",
      "inventory_objects",
      "inventory_definitions",
      "audit_events",
      "role_members",
      "business_roles",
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
