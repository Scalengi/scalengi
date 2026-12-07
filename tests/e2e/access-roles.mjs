import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// ADR 0032: access role matrix, custom role, defaults, assignment and delegation.
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = [
  "Propriétaire des rôles",
  "Membre des rôles",
  "Responsable des accès",
].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `roles-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const [owner, member, delegate] = users;
const origin = "http://127.0.0.1:8203";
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
      // Only the owner administers the instance: the delegate's tabs come from its role.
      instanceAdmin: (value) => value.user.id === owner.user.id,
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
    },
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const rolesOf = async () => (await request("/access-roles")).roles;
const roleNamed = async (name) =>
  (await rolesOf()).find((role) => role.name === name);
const captures = resolve("reports/screenshots/access-roles");
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Rôles de recette",
      metamodel: "empty",
    })
  ).id;
  for (const user of [member, delegate])
    await request("/members", "POST", {
      email: user.user.email,
      role: "member",
      roleIds: [],
    });
  const memberId = (await request("/members")).members.find(
    (m) => m.email === member.user.email,
  ).id;
  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port: 8203 });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (user) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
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
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    return { context, page };
  };
  const cell = (page, permission, role) =>
    page.getByRole("checkbox", {
      name: `${permission} · ${role}`,
      exact: true,
    });

  // The roles as a list, the selected role as a sheet with one level per family.
  const roleList = (p) =>
    p.getByRole("list", { name: "Rôles d’accès de l’organisation" });
  const pick = async (p, role) => {
    await roleList(p)
      .getByRole("button", { name: new RegExp(`^${role}`) })
      .click();
    await expect(
      p.getByRole("heading", { level: 3, name: role, exact: true }),
    ).toBeVisible();
  };
  const levels = (p, family, role) =>
    p.getByRole("radiogroup", { name: `${family} · ${role}`, exact: true });
  const detail = async (p, family) => {
    const toggle = p.getByRole("button", {
      name: `${family} : afficher ou masquer les droits`,
      exact: true,
    });
    if ((await toggle.getAttribute("aria-expanded")) !== "true")
      await toggle.click();
  };
  const { page } = await open(owner);
  await page.goto(origin + "/#admin/access-roles");
  for (const role of ["Administrateur", "Membre", "Lecteur"])
    await expect(
      roleList(page).getByRole("button", { name: new RegExp(`^${role}`) }),
    ).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 3, name: "Membre", exact: true }),
  ).toBeVisible();
  await expect(
    levels(page, "Schémas", "Membre").getByRole("radio", {
      name: "Gestion",
      exact: true,
    }),
  ).toHaveAttribute("aria-checked", "true");
  await expect(
    levels(page, "Catalogues", "Membre").getByRole("radio", {
      name: "Modification",
      exact: true,
    }),
  ).toHaveAttribute("aria-checked", "true");
  await page.screenshot({
    path: resolve(captures, "roles-matrice-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await pick(page, "Lecteur");
  await expect(
    levels(page, "Schémas", "Lecteur").getByRole("radio", {
      name: "Lecture",
      exact: true,
    }),
  ).toHaveAttribute("aria-checked", "true");
  await pick(page, "Administrateur");
  await expect(
    levels(page, "Schémas", "Administrateur").getByRole("radio", {
      name: "Gestion",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    levels(page, "Schémas", "Administrateur").getByRole("radio", {
      name: "Gestion",
      exact: true,
    }),
  ).toHaveAttribute("aria-checked", "true");

  // The detail of a family opens on demand, with one box per permission.
  await pick(page, "Membre");
  const toggle = page.getByRole("button", {
    name: "Administration : afficher ou masquer les droits",
    exact: true,
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(cell(page, "Gérer les rôles d’accès", "Membre")).toBeVisible();
  await toggle.click();
  await expect(cell(page, "Gérer les rôles d’accès", "Membre")).toHaveCount(0);

  // The comparison replaces the sheet in place, one level per family and role, read-only.
  const compareButton = page.getByRole("button", {
    name: "Comparer les rôles",
    exact: true,
  });
  await compareButton.click();
  await expect(compareButton).toHaveAttribute("aria-pressed", "true");
  const compare = page.getByRole("region", {
    name: "Comparer les rôles d’accès",
    exact: true,
  });
  const matrix = compare.getByRole("table", {
    name: "Droits de chaque rôle d’accès",
  });
  for (const role of ["Administrateur", "Membre", "Lecteur"])
    await expect(
      matrix.getByRole("columnheader", { name: role, exact: true }),
    ).toBeVisible();
  await expect(
    matrix.getByRole("row", { name: /^Schémas/ }).getByRole("cell"),
  ).toHaveText(["Gestion", "Gestion", "Lecture"]);
  await expect(compare.getByRole("checkbox")).toHaveCount(0);
  await page.screenshot({
    path: resolve(captures, "roles-comparer-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await compareButton.click();
  await expect(compare).toHaveCount(0);

  // A custom role starts empty and is selected; detail boxes, then a level, are saved from a draft.
  await page
    .getByRole("button", { name: "Créer un rôle", exact: true })
    .click();
  const create = page.getByRole("region", {
    name: "Créer un rôle d’accès",
    exact: true,
  });
  await create
    .getByRole("textbox", { name: "Nom", exact: true })
    .fill("Exporteur");
  await create
    .getByRole("combobox", { name: "Partir des droits de", exact: true })
    .selectOption({ label: "Aucun droit" });
  await create
    .getByRole("button", { name: "Créer un rôle", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { level: 3, name: "Exporteur", exact: true }),
  ).toBeVisible();
  await expect(
    levels(page, "Schémas", "Exporteur").getByRole("radio", {
      name: "Aucun",
      exact: true,
    }),
  ).toHaveAttribute("aria-checked", "true");
  await detail(page, "Schémas");
  await cell(page, "Lire les schémas", "Exporteur").check();
  await cell(page, "Exporter", "Exporteur").check();
  await expect(
    levels(page, "Schémas", "Exporteur").getByRole("radio", { checked: true }),
  ).toHaveCount(0);
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "1 rôle modifié, non enregistré" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Enregistrer les droits", exact: true })
    .click();
  await expect(
    page.getByText("Droits enregistrés.", { exact: true }),
  ).toBeVisible();
  assert.deepEqual((await roleNamed("Exporteur")).permissions, [
    "process.export",
    "process.read",
  ]);
  await levels(page, "Référentiel", "Exporteur")
    .getByRole("radio", { name: "Lecture", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Enregistrer les droits", exact: true })
    .click();
  await expect(
    page.getByText("Droits enregistrés.", { exact: true }),
  ).toBeVisible();
  // Reading the repository opens the Inventories area (browse) as well.
  assert.deepEqual((await roleNamed("Exporteur")).permissions, [
    "inventory.browse",
    "inventory.read",
    "process.export",
    "process.read",
  ]);

  // Lecteur loses Commenter, then gets its defaults back.
  const viewerDefaults = (await request("/access-roles")).defaults.viewer;
  await pick(page, "Lecteur");
  await detail(page, "Schémas");
  await cell(page, "Commenter", "Lecteur").uncheck();
  await expect(
    levels(page, "Schémas", "Lecteur").getByRole("radio", { checked: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Enregistrer les droits", exact: true })
    .click();
  await expect(
    page.getByText("Droits enregistrés.", { exact: true }),
  ).toBeVisible();
  assert.equal(
    (await rolesOf())
      .find((role) => role.systemKey === "viewer")
      .permissions.includes("process.comment"),
    false,
  );
  await page
    .getByRole("button", {
      name: "Rétablir les valeurs par défaut de Lecteur",
      exact: true,
    })
    .click();
  await expect(cell(page, "Commenter", "Lecteur")).toBeChecked();
  await page
    .getByRole("button", { name: "Enregistrer les droits", exact: true })
    .click();
  await expect(
    page.getByText("Droits enregistrés.", { exact: true }),
  ).toBeVisible();
  // A permission of an extension absent from this installation stays stored, without effect.
  const { available } = await request("/access-roles");
  assert.deepEqual(
    (await rolesOf())
      .find((role) => role.systemKey === "viewer")
      .permissions.filter((key) => available.includes(key))
      .sort(),
    [...viewerDefaults].sort(),
  );

  // Users: role, functions and activity are edited in the panel on the right, then saved.
  const quality = (
    await request("/roles", "POST", { name: "Qualité", parentId: null })
  ).id;
  await page.goto(origin + "/#admin/members");
  const memberOf = (name) =>
    page.getByRole("complementary", { name, exact: true });
  const saveMember = async (panel) => {
    const save = panel.getByRole("button", {
      name: "Enregistrer",
      exact: true,
    });
    await save.click();
    // Once saved, nothing is left to save: the button is disabled or the panel closes.
    await expect(save.and(panel.page().locator(":enabled"))).toHaveCount(0);
  };
  await page.getByRole("row", { name: /Membre des rôles/ }).click();
  const memberPanel = memberOf("Membre des rôles");
  const selector = memberPanel.getByRole("combobox", {
    name: "Rôle d’accès de Membre des rôles",
    exact: true,
  });
  await expect(selector.locator("option")).toHaveText([
    "Administrateur",
    "Membre",
    "Lecteur",
    "Exporteur",
    "Administrateur · propriétaire",
  ]);
  await selector.selectOption({ label: "Exporteur" });
  await memberPanel
    .getByRole("checkbox", { name: "Qualité", exact: true })
    .check();
  await saveMember(memberPanel);
  await expect
    .poll(async () => {
      const saved = (await request("/members")).members.find(
        (m) => m.id === memberId,
      );
      return [saved.accessRoleId, saved.roleIds];
    })
    .toEqual([(await roleNamed("Exporteur")).id, [quality]]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page
      .getByRole("row", { name: /Membre des rôles/ })
      .getByText("Qualité", { exact: true }),
  ).toBeVisible();
  // Deactivated: the membership stays, the member loses access; then reactivated.
  const active = memberPanel.getByRole("switch", {
    name: "Membre des rôles actif",
    exact: true,
  });
  await expect(active).toBeChecked();
  await active.uncheck();
  await saveMember(memberPanel);
  await expect
    .poll(
      async () =>
        (await request("/members")).members.find((m) => m.id === memberId)
          .active,
    )
    .toBe(false);
  await expect(
    page
      .getByRole("row", { name: /Membre des rôles/ })
      .getByText("Désactivé", { exact: true }),
  ).toBeVisible();
  const blocked = await open(member);
  await blocked.page.goto(origin + "/#admin/access-roles");
  await expect(
    blocked.page.getByText("Rôles de recette", { exact: true }),
  ).toHaveCount(0);
  await blocked.context.close();
  await page.screenshot({
    path: resolve(captures, "utilisateurs-desactive-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await active.check();
  await saveMember(memberPanel);
  await expect
    .poll(
      async () =>
        (await request("/members")).members.find((m) => m.id === memberId)
          .active,
    )
    .toBe(true);
  // Removing asks first, in the panel itself.
  await memberPanel
    .getByRole("button", { name: "Retirer Membre des rôles", exact: true })
    .click();
  const removal = memberPanel.getByRole("alert");
  await expect(removal).toContainText("Retirer · Membre des rôles");
  await removal.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(removal).toHaveCount(0);
  const exporter = await roleNamed("Exporteur");
  assert.equal(
    (await request("/members")).members.find((m) => m.id === memberId)
      .accessRoleId,
    exporter.id,
  );
  // Oneself and the owner always stay active.
  await page.getByRole("row", { name: /Propriétaire des rôles/ }).click();
  const ownerPanel = memberOf("Propriétaire des rôles");
  await expect(
    ownerPanel.getByRole("switch", {
      name: "Propriétaire des rôles actif",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    ownerPanel.getByRole("combobox", {
      name: "Rôle d’accès de Propriétaire des rôles",
      exact: true,
    }),
  ).toHaveValue("owner");
  await page.screenshot({
    path: resolve(captures, "utilisateurs-roles-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.goto(origin + "/#admin/access-roles");
  await pick(page, "Exporteur");
  await expect(
    page.getByRole("button", { name: "Supprimer Exporteur", exact: true }),
  ).toBeDisabled();

  // The member with Exporteur sees no administration tab.
  const reader = await open(member);
  await reader.page.goto(origin + "/#admin/access-roles");
  await expect(
    reader.page.getByText(
      "Cette rubrique est réservée aux administrateurs de l’organisation.",
      { exact: true },
    ),
  ).toBeVisible();
  await reader.context.close();

  // Delegation: a role manager sees Users, Roles and Functions, never Catalogues, and can only add what it holds.
  const manager = (
    await request("/access-roles", "POST", {
      name: "Gestion des accès",
      permissions: [
        "process.read",
        "process.export",
        "members.manage",
        "roles.manage",
        // Business functions are their own permission.
        "functions.manage",
      ],
    })
  ).id;
  const delegateId = (await request("/members")).members.find(
    (m) => m.email === delegate.user.email,
  ).id;
  await request(`/members/${delegateId}`, "PUT", {
    role: "member",
    accessRoleId: manager,
    roleIds: [],
  });
  const delegated = await open(delegate);
  await delegated.page.goto(origin + "/#admin/access-roles");
  const tabs = delegated.page.getByRole("navigation", {
    name: "Administration",
    exact: true,
  });
  await expect(tabs.getByRole("button")).toHaveText([
    "Utilisateurs",
    "Rôles d’accès",
    "Fonctions",
  ]);
  await pick(delegated.page, "Exporteur");
  await detail(delegated.page, "Schémas");
  await expect(cell(delegated.page, "Exporter", "Exporteur")).toBeEnabled();
  await expect(
    cell(delegated.page, "Modifier les schémas", "Exporteur"),
  ).toBeDisabled();
  // A level that adds a permission the manager does not hold cannot be chosen.
  await expect(
    levels(delegated.page, "Schémas", "Exporteur").getByRole("radio", {
      name: "Modification",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    levels(delegated.page, "Schémas", "Exporteur").getByRole("radio", {
      name: "Aucun",
      exact: true,
    }),
  ).toBeEnabled();
  // A permission the manager does not hold cannot be taken away either (ADR 0032).
  await pick(delegated.page, "Membre");
  await expect(
    cell(delegated.page, "Modifier les schémas", "Membre"),
  ).toBeChecked();
  await expect(
    cell(delegated.page, "Modifier les schémas", "Membre"),
  ).toBeDisabled();
  await delegated.page.screenshot({
    path: resolve(captures, "roles-delegation-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await delegated.context.close();

  // English, then dark and mobile: the matrix scrolls inside its frame, never the page.
  await request("/preferences", "PUT", { locale: "en", theme: "dark" });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Access roles", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("list", { name: "Access roles of the organization" })
      .getByRole("button", { name: /^Viewer/ }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "roles-matrice-en-dark.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Compare roles", exact: true })
    .click();
  await expect(
    page
      .getByRole("table", { name: "Permissions of each access role" })
      .getByRole("columnheader", { name: "Viewer", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "roles-matrice-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });

  assert.deepEqual(errors, []);
  console.log(
    "Access roles browser passed: role list and sheet with family levels, locked administrator, detail on demand, read-only comparison, custom role saved from a draft, viewer reset to defaults, single role selector with owner flag, role in use kept, member without admin tabs, delegated manager limited to what it holds, English, dark and mobile.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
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
