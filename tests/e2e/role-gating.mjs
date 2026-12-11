import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// ADR 0032: the interface follows the access role. Same diagram, four accounts:
// administrator, Membre, Lecteur (with an edit grant, D4) and a custom Exporteur role.
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = [
  "Admin des droits",
  "Membre des droits",
  "Lecteur des droits",
  "Exporteur des droits",
].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `gating-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const [owner, member, viewer, exporter] = users;
const origin = "http://127.0.0.1:8204";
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
    },
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const captures = resolve("reports/screenshots/role-gating-1");
const deniedEdit = "Votre rôle d’accès ne permet pas de modifier les schémas.";
const deniedExport = "Votre rôle d’accès ne permet pas d’exporter.";
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Droits de recette",
      metamodel: "empty",
    })
  ).id;
  const { roles } = await request("/access-roles");
  const system = (key) => roles.find((role) => role.systemKey === key).id;
  const exporterRole = (
    await request("/access-roles", "POST", {
      name: "Exporteur",
      permissions: ["process.read", "process.export"],
    })
  ).id;
  const memberOf = async (user, accessRoleId) => {
    await request("/members", "POST", {
      email: user.user.email,
      role: "member",
      accessRoleId,
      roleIds: [],
    });
  };
  await memberOf(member, system("member"));
  await memberOf(viewer, system("viewer"));
  await memberOf(exporter, exporterRole);
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Catalogue des droits",
      libraryKeys: ["bpmn"],
    })
  ).id;
  const process = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Processus des droits",
      status: "active",
    })
  ).id;
  // Everyone receives edit on the diagram: only the role decides what each one can do.
  for (const user of [member, viewer, exporter])
    await request(`/processes/${process}/permissions`, "POST", {
      userId: user.user.id,
      roleId: null,
      permission: "edit",
    });
  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port: 8204 });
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
  const canvas = async (page) => {
    await page.goto(origin + `/#modeling/${process}?mode=edit`);
    await page.locator(".sd-workbench").waitFor();
    return page.getByRole("toolbar", {
      name: "Actions du schéma",
      exact: true,
    });
  };
  const exportButton = (actions) =>
    actions.getByRole("button", { name: "Exporter", exact: true });

  // Administrator: every action, including sharing.
  const admin = await open(owner);
  let actions = await canvas(admin.page);
  await expect(
    actions.getByRole("button", { name: "Mode édition", exact: true }),
  ).toBeVisible();
  await expect(exportButton(actions)).toBeEnabled();
  await actions
    .getByRole("button", { name: "Mode édition", exact: true })
    .click();
  await expect(
    actions.getByRole("button", { name: "Partager", exact: true }),
  ).toBeVisible();
  // Even the administrator has no Reports entry any more.
  await admin.page.goto(origin + "/#home");
  const adminSidebar = admin.page.locator("#scalengi-navigation");
  await expect(
    adminSidebar.getByRole("link", { name: "Inventaires", exact: true }),
  ).toBeVisible();
  await expect(
    adminSidebar.getByRole("link", { name: "Rapports", exact: true }),
  ).toHaveCount(0);
  const lot83 = resolve("reports/screenshots/role-gating-2");
  await mkdir(lot83, { recursive: true });
  await admin.page.screenshot({
    path: resolve(lot83, "navigation-sans-rapports.png"),
    animations: "disabled",
  });
  await admin.context.close();

  // Membre: edits and exports through its edit grant; sharing stays with the managers, as before.
  const asMember = await open(member);
  actions = await canvas(asMember.page);
  await expect(
    actions.getByRole("button", { name: "Mode édition", exact: true }),
  ).toBeVisible();
  await expect(exportButton(actions)).toBeEnabled();
  // Versions sit in the reading bar.
  await actions
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await asMember.page
    .getByRole("button", { name: "Historique des versions", exact: true })
    .click();
  await expect(
    asMember.page.getByRole("region", {
      name: "Versions en vigueur",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    asMember.page.getByText(
      "Votre rôle d’accès ne permet pas de gérer les versions.",
      { exact: true },
    ),
  ).toHaveCount(0);
  await asMember.page.goto(origin + "/#home");
  await expect(
    asMember.page
      .locator("#scalengi-navigation")
      .getByRole("link", { name: "Inventaires", exact: true }),
  ).toBeVisible();
  await asMember.context.close();

  // Lecteur with an edit grant (D4): reads and exports, the edit mode is explained, versions too.
  const asViewer = await open(viewer);
  actions = await canvas(asViewer.page);
  await expect(
    actions.getByRole("button", { name: "Mode édition", exact: true }),
  ).toHaveCount(0);
  await expect(actions.locator(".workspace-mode-label")).toHaveAttribute(
    "title",
    deniedEdit,
  );
  await expect(exportButton(actions)).toBeEnabled();
  // A reader sees no versions at all.
  await expect(
    asViewer.page.getByRole("button", {
      name: "Historique des versions",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    asViewer.page.getByRole("button", { name: "Publier", exact: true }),
  ).toHaveCount(0);
  await asViewer.page.screenshot({
    path: resolve(captures, "lecteur-versions.png"),
    animations: "disabled",
  });
  // Without process.export, the export button explains itself instead of disappearing.
  const listing = await request("/access-roles");
  const known = (key) => listing.available.includes(key);
  const viewerRole = listing.roles.find((role) => role.systemKey === "viewer");
  const viewerDefaults = {
    ...viewerRole,
    permissions: viewerRole.permissions.filter(known),
  };
  await request(`/access-roles/${viewerDefaults.id}`, "PUT", {
    name: viewerDefaults.name,
    permissions: viewerDefaults.permissions.filter(
      (key) => key !== "process.export",
    ),
  });
  actions = await canvas(asViewer.page);
  await asViewer.page.reload();
  await asViewer.page.locator(".sd-workbench").waitFor();
  await expect(exportButton(actions)).toBeDisabled();
  await exportButton(actions).hover({ force: true });
  await expect(
    asViewer.page.getByRole("tooltip").filter({ hasText: deniedExport }),
  ).toBeVisible();
  await asViewer.page.screenshot({
    path: resolve(captures, "lecteur-export-refuse.png"),
    animations: "disabled",
  });
  await request(`/access-roles/${viewerDefaults.id}`, "PUT", {
    name: viewerDefaults.name,
    permissions: viewerDefaults.permissions,
  });
  await asViewer.context.close();

  // Exporteur: reads and exports only; no repository (and no Reports page).
  const asExporter = await open(exporter);
  actions = await canvas(asExporter.page);
  await expect(actions.locator(".workspace-mode-label")).toHaveAttribute(
    "title",
    deniedEdit,
  );
  await expect(exportButton(actions)).toBeEnabled();
  await exportButton(actions).click();
  await expect(
    asExporter.page.getByRole("dialog", {
      name: "Exporter le schéma",
      exact: true,
    }),
  ).toBeVisible();
  await asExporter.page.keyboard.press("Escape");
  await asExporter.page.goto(origin + "/#home");
  const sidebar = asExporter.page.locator("#scalengi-navigation");
  await expect(
    sidebar.getByRole("link", { name: "Remontées terrain", exact: true }),
  ).toBeVisible();
  for (const name of ["Inventaires", "Rapports"])
    await expect(sidebar.getByRole("link", { name, exact: true })).toHaveCount(
      0,
    );
  // The organization switcher names the access role, not the governance level « Membre ».
  await expect(
    asExporter.page.locator(".organization-switch small"),
  ).toHaveText("Exporteur");
  await asExporter.page.goto(origin + "/#inventory");
  await expect(
    asExporter.page.getByRole("heading", {
      name: "Accès non autorisé",
      exact: true,
    }),
  ).toBeVisible();
  await asExporter.page.screenshot({
    path: resolve(captures, "exporteur-acces-refuse.png"),
    animations: "disabled",
  });

  // A module settings section opens with its declared permission, without the admin tabs;
  // Modélisation needs org.settings, which this role does not hold.
  await request(`/access-roles/${exporterRole}`, "PUT", {
    name: "Exporteur",
    permissions: [
      "process.read",
      "process.export",
      "inventory.read",
      "metamodel.manage",
    ],
  });
  await asExporter.page.goto(origin + "/#settings/metamodel");
  await asExporter.page.reload();
  const tabs = asExporter.page.getByRole("navigation", {
    name: "Paramètres de l’outil",
    exact: true,
  });
  await expect(tabs.getByRole("button")).toHaveText([
    "Général",
    "Métamodèle",
    "Flux OData",
  ]);
  await expect(
    asExporter.page.getByText(
      "Votre rôle d’accès n’ouvre pas cette rubrique.",
      { exact: true },
    ),
  ).toHaveCount(0);
  await expect(
    sidebar.getByRole("link", { name: "Inventaires", exact: true }),
  ).toBeVisible();
  await asExporter.page.goto(origin + "/#settings/catalogs");
  await expect(
    asExporter.page.getByText(
      "Votre rôle d’accès n’ouvre pas cette rubrique.",
      { exact: true },
    ),
  ).toBeVisible();
  await asExporter.context.close();

  assert.deepEqual(errors, []);
  console.log(
    "Role gating browser passed: administrator with every action, member editing and exporting, viewer with an edit grant kept in reading with explained edit and versions, export disabled with its reason, exporter limited to reading and exporting, named Exporteur in the organization switcher, module pages explained, module settings opened by permission.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "audit_events",
      "modeling_sessions",
      "favorites",
      "process_permissions",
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
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((user) => user.user.id),
  ]);
  await admin.end();
}
