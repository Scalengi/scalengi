import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import {
  addNode,
  bundledLibraries,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
} from "../../services/core-api/tests/support/presentation.ts";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// ADR 0054: an administrator sees the application as an access role and/or a function,
// always knows it, changes nothing, and comes back to the same page.
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const registry = createRegistryFromLibraries(bundledLibraries);
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = ["Admin Vue", "Membre Vue"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `view-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const [owner, member] = users;
const origin = "http://127.0.0.1:8254";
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
/** Writes a document through a short-lived live session, like the editor does. */
async function seed(processId) {
  const initial = await request(`/processes/${processId}/document`);
  const transaction = createTransaction(
    initial.document,
    addNode(
      initial.document,
      registry,
      "core:activity",
      { x: 0, y: 120 },
      "Contrôle",
    ),
    { id: randomUUID(), baseRevision: initial.revision },
  );
  const path = `/processes/${processId}/document`;
  const session = (await request(`${path}/live/sessions`, "POST", {}))
    .sessionId;
  await request(`${path}/live/${session}`, "POST", {
    sequence: 1,
    presence: { selectedElementIds: [] },
    lockIds: transactionElementIds(transaction),
  });
  await request(`${path}/transactions`, "POST", {
    transaction,
    sessionId: session,
    locks: [],
  });
  await request(`${path}/live/${session}`, "DELETE");
}
const captures = resolve("reports/screenshots/view-as");
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Recette voir en tant que",
      metamodel: "empty",
    })
  ).id;
  const { roles } = await request("/access-roles");
  const system = (key) => roles.find((role) => role.systemKey === key).id;
  const auditor = (
    await request("/access-roles", "POST", {
      name: "Auditeur",
      permissions: ["process.read", "process.export"],
    })
  ).id;
  const quality = (await request("/roles", "POST", { name: "Qualité" })).id;
  await request("/members", "POST", {
    email: member.user.email,
    role: "member",
    accessRoleId: system("member"),
    roleIds: [quality],
  });
  const catalog = async (name) =>
    (await request("/catalogs", "POST", { name })).id;
  const shared = await catalog("Catalogue de la qualité");
  await catalog("Catalogue personnel");
  await request(`/catalogs/${shared}/permissions`, "POST", {
    userId: null,
    roleId: quality,
    permission: "manage",
  });
  const process = (
    await request(`/catalogs/${shared}/processes`, "POST", {
      name: "Contrôle à réception",
      status: "active",
    })
  ).id;
  await seed(process);
  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port: 8254 });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (user) => {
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
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    return { context, page };
  };
  const { context, page } = await open(owner);
  const shot = (name, target = page) =>
    target.screenshot({
      path: resolve(captures, `${name}.png`),
      animations: "disabled",
    });
  const bar = page.getByRole("region", { name: "Voir en tant que" });
  const dialog = page.getByRole("dialog", { name: "Voir en tant que" });
  const entry = (target, name) =>
    target.getByRole("button", { name: `Catalogue ${name}`, exact: true });
  const menu = async (target = page) => {
    await target.locator(".account-menu summary").click();
    return target.locator(".account-dropdown");
  };

  // 1. The entry sits in the account menu; a choice is needed to start.
  await page.goto(origin + "/#processes");
  await expect(entry(page, "Catalogue personnel")).toBeVisible();
  const own = await menu();
  await expect(own.getByRole("button", { name: "Mon compte" })).toBeVisible();
  await shot("menu");
  await own.getByRole("button", { name: "Voir en tant que…" }).click();
  const start = dialog.getByRole("button", { name: "Commencer" });
  await expect(start).toBeDisabled();
  // A function alone keeps the Administrator role: the dialog says what it means.
  await dialog
    .getByRole("combobox", { name: "Fonction" })
    .selectOption(quality);
  await expect(dialog.getByText("qui ouvre tout")).toBeVisible();
  await dialog
    .getByRole("combobox", { name: "Rôle d’accès" })
    .selectOption(system("viewer"));
  await expect(
    dialog.getByText("Vous verrez l’application avec : Lecteur · Qualité."),
  ).toBeVisible();
  await expect(dialog.getByText("qui ouvre tout")).toHaveCount(0);
  await shot("choix");
  await start.click();

  // 2. The strip, the frame and the tab title say it; the page follows the rights.
  await expect(bar).toContainText("Lecteur");
  await expect(bar).toContainText("Qualité");
  await expect(bar).toContainText("Lecture seule");
  await expect(page).toHaveTitle(/^Vue Lecteur · Qualité/);
  await expect(page.locator(".view-as-frame")).toBeAttached();
  await expect(entry(page, "Catalogue de la qualité")).toBeVisible();
  await expect(entry(page, "Catalogue personnel")).toHaveCount(0);
  assert.match(page.url(), /#processes/);
  const viewed = await menu();
  await expect(viewed.getByRole("button", { name: "Mon compte" })).toHaveCount(
    0,
  );
  await expect(
    viewed.getByRole("link", { name: "Administration" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.click(900, 700);
  await shot("lecteur");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(500);
  await shot("lecteur-sombre");
  await page.emulateMedia({ colorScheme: "light" });

  // 3. A refresh keeps the view; another tab opens as the administrator.
  await page.reload();
  await expect(bar).toContainText("Lecteur");
  const other = await context.newPage();
  await other.goto(origin + "/#processes");
  await expect(entry(other, "Catalogue personnel")).toBeVisible();
  await expect(other.locator(".view-as-bar")).toHaveCount(0);
  await other.close();

  // 4. As a member who manages the catalogue: the editor opens, an edit is taken back.
  await page.goto(`${origin}/#modeling/${process}?mode=edit`);
  await bar.getByRole("button", { name: "Changer de vue" }).click();
  await dialog
    .getByRole("combobox", { name: "Rôle d’accès" })
    .selectOption(system("member"));
  await dialog.getByRole("button", { name: "Changer", exact: true }).click();
  await expect(bar).toContainText("Membre");
  const nodes = page.locator(".react-flow__node");
  // The shortcut answers once the camera has settled on the diagram.
  await expect(async () => {
    await nodes.filter({ hasText: "Contrôle" }).click();
    await page.keyboard.press("ControlOrMeta+d");
    await expect(
      page.getByText("Lecture seule : rien n’est modifié"),
    ).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20000 });
  await expect(nodes).toHaveCount(1);
  await shot("editeur");
  assert.equal(
    (await request(`/processes/${process}/document`)).document.nodes.length,
    1,
  );

  // What stays the administrator's own is marked as such.
  await bar.getByRole("button", { name: "Changer de vue" }).click();
  await dialog.getByRole("combobox", { name: "Fonction" }).selectOption("");
  await dialog.getByRole("button", { name: "Changer", exact: true }).click();
  await expect(bar).toContainText("Aucune fonction (à vous)");
  await expect(bar).toContainText("Membre");

  // 5. In full screen, the reminder stays above the diagram.
  await page.evaluate(() =>
    document.querySelector(".modeling-route").requestFullscreen(),
  );
  await expect(page.locator(".view-as-fullscreen")).toBeVisible();
  await expect(page.locator(".view-as-fullscreen")).toContainText("Membre");
  await shot("plein-ecran");
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.locator(".view-as-fullscreen")).toBeHidden();

  // 6. On a phone, the strip keeps the names and the way out.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/#processes");
  await expect(bar.getByText("Membre")).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Quitter la vue" }),
  ).toBeVisible();
  await shot("telephone");
  await page.setViewportSize({ width: 1440, height: 900 });

  // 7. The role disappears meanwhile: said plainly, never replaced by one's own rights.
  await bar.getByRole("button", { name: "Changer de vue" }).click();
  await dialog
    .getByRole("combobox", { name: "Rôle d’accès" })
    .selectOption(auditor);
  await dialog.getByRole("combobox", { name: "Fonction" }).selectOption("none");
  await dialog.getByRole("button", { name: "Changer", exact: true }).click();
  await expect(bar).toContainText("Auditeur");
  await expect(bar).toContainText("Aucune fonction");
  await request(`/access-roles/${auditor}`, "DELETE");
  await page.goto(origin + "/#home");
  await expect(
    page.getByRole("heading", { name: "Cette vue n’est plus disponible" }),
  ).toBeVisible();
  await shot("vue-perdue");

  // 8. Leaving gives the page back, with one's own rights.
  await page.getByRole("button", { name: "Quitter la vue" }).click();
  await page.goto(origin + "/#processes");
  await expect(entry(page, "Catalogue personnel")).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(page).toHaveTitle("Scalengi");
  const { events } = await request("/audit-events?family=view-as");
  assert.deepEqual(
    events.map((event) => event.action),
    [
      "view-as.exited",
      "view-as.changed",
      "view-as.changed",
      "view-as.changed",
      "view-as.started",
    ],
  );
  await page.goto(origin + "/#admin/audit");
  await expect(
    page.getByText("Vue en tant que commencée").first(),
  ).toBeVisible();
  await shot("journal");

  // 9. A member never gets the entry.
  const asMember = await open(member);
  await asMember.page.goto(origin + "/#processes");
  const theirs = await menu(asMember.page);
  await expect(
    theirs.getByRole("button", { name: "Mon compte" }),
  ).toBeVisible();
  await expect(
    theirs.getByRole("button", { name: "Voir en tant que…" }),
  ).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log("View as a role or a function: verified");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization) {
    const { rows } = await admin.query(
      "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.table_schema='public' AND c.column_name='org_id' AND t.table_type='BASE TABLE'",
    );
    let pending = rows.map((row) => row.table_name);
    for (let pass = 0; pending.length && pass < 20; pass++) {
      const failed = [];
      for (const table of pending)
        await admin
          .query(`DELETE FROM ${table} WHERE org_id=$1`, [organization])
          .catch(() => failed.push(table));
      pending = failed;
    }
    await admin.query("DELETE FROM organizations WHERE id=$1", [organization]);
  }
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((user) => user.user.id),
  ]);
  await admin.end();
}
