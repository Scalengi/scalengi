import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// ADR 0039: finer administration permissions in the access role matrix, and a
// light administrator who reads the audit log and manages business functions only.
// Run: python3 scripts/test-workspace.py --admin-permissions-browser
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = ["Propriétaire de l’outil", "Administratrice légère"].map(
  (displayName) => ({
    user: {
      id: randomUUID(),
      email: `admin-permissions-${randomUUID()}@scalengi.invalid`,
      displayName,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }),
);
const [owner, light] = users;
const origin = "http://127.0.0.1:8216";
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
const captures = resolve("reports/screenshots/admin-permissions");
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Administration fine",
      metamodel: "empty",
    })
  ).id;
  const role = (
    await request("/access-roles", "POST", {
      name: "Administration légère",
      permissions: ["process.read", "audit.read", "functions.manage"],
    })
  ).id;
  await request("/members", "POST", {
    email: light.user.email,
    role: "member",
    accessRoleId: role,
    roleIds: [],
  });
  await request("/roles", "POST", { name: "Pilote qualité", parentId: null });
  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port: 8216 });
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

  // The owner sees the eight administration permissions of the role, at the Read level
  // plus business functions: a custom set.
  const asOwner = await open(owner);
  await asOwner.page.goto(origin + "/#admin/access-roles");
  await asOwner.page
    .getByRole("list", { name: "Rôles d’accès de l’organisation" })
    .getByRole("button", { name: /^Administration légère/ })
    .click();
  const toggle = asOwner.page.getByRole("button", {
    name: "Administration : afficher ou masquer les droits",
    exact: true,
  });
  await toggle.click();
  const box = (label) =>
    asOwner.page.getByRole("checkbox", {
      name: `${label} · Administration légère`,
      exact: true,
    });
  for (const label of [
    "Paramètres de l’outil",
    "Gérer le métamodèle",
    "Configurer les sources OData des inventaires",
    "Gérer les utilisateurs",
    "Gérer les rôles d’accès",
    "Gérer les fonctions métier",
    "Consulter le journal d’audit",
    "Gérer l’authentification",
  ])
    await expect(box(label)).toBeVisible();
  await expect(box("Consulter le journal d’audit")).toBeChecked();
  await expect(box("Gérer les fonctions métier")).toBeChecked();
  await expect(box("Gérer les utilisateurs")).not.toBeChecked();
  const levels = asOwner.page.getByRole("radiogroup", {
    name: "Administration · Administration légère",
    exact: true,
  });
  await expect(
    levels.getByRole("radio", { name: "Lecture", exact: true }),
  ).toBeVisible();
  await expect(
    levels.getByRole("radio", { name: "Modification", exact: true }),
  ).toBeVisible();
  await asOwner.page.screenshot({
    path: resolve(captures, "role-administration-fine.png"),
    fullPage: true,
    animations: "disabled",
  });
  await asOwner.context.close();

  // The light administrator reads the audit log, without changing its retention, and
  // manages business functions, without access roles or users.
  const asLight = await open(light);
  await asLight.page.goto(origin + "/#admin/audit");
  const tabs = asLight.page.getByRole("navigation", {
    name: "Administration",
    exact: true,
  });
  await expect(
    tabs.getByRole("button", { name: "Journal d’audit", exact: true }),
  ).toBeVisible();
  await expect(
    tabs.getByRole("button", { name: "Utilisateurs", exact: true }),
  ).toHaveCount(0);
  await expect(
    asLight.page.getByRole("heading", { name: "Journal d’audit", exact: true }),
  ).toBeVisible();
  await expect(
    asLight.page
      .getByRole("grid", { name: "Journal d’audit", exact: true })
      .getByRole("row")
      .nth(1),
  ).toContainText("Pilote qualité");
  // The retention opens in the side panel, read-only: its field is disabled.
  await asLight.page
    .getByRole("button", { name: "Conservation du journal", exact: true })
    .click();
  await expect(
    asLight.page.getByRole("heading", {
      name: "Conservation du journal",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    asLight.page.getByLabel("Durée de conservation (jours)", { exact: false }),
  ).toBeDisabled();
  await asLight.page.screenshot({
    path: resolve(captures, "journal-lecture-seule.png"),
    fullPage: true,
    animations: "disabled",
  });
  await tabs.getByRole("button", { name: "Fonctions", exact: true }).click();
  await expect(
    asLight.page.getByRole("heading", {
      name: "Fonctions métier",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    asLight.page.getByRole("heading", { name: "Rôles d’accès", exact: true }),
  ).toHaveCount(0);
  await asLight.page.screenshot({
    path: resolve(captures, "fonctions-sans-roles.png"),
    fullPage: true,
    animations: "disabled",
  });
  await asLight.context.close();
  assert.deepEqual(errors, []);
  console.log(
    "Admin permissions browser passed: eight administration permissions in the role detail, audit log read without retention, business functions without access roles or users.",
  );
} finally {
  await browser?.close();
  await app.close();
  if (organization)
    for (const table of [
      "audit_events",
      "role_members",
      "business_roles",
      "memberships",
      "access_roles",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [organization],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
  await database.close();
}
