// Audit log in Settings, for administrators only: detailed events and retention.
// Run: python3 scripts/test-workspace.py --audit-log-browser
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable database required",
);
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = ["Camille Responsable", "Lou Terrain"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `audit-log-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const origin = "http://127.0.0.1:8217";
const captures = resolve("reports/screenshots/audit-log");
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
        const actor = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!actor) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return actor;
      },
    },
  },
);
let organization, browser;
async function request(path, method = "GET", payload, user = users[0]) {
  const r = await app.inject({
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
  assert.equal(r.statusCode, 200, `${path}: ${r.body}`);
  return r.json();
}
try {
  await database.ready();
  for (const u of users) await request("/workspace", "GET", undefined, u);
  organization = (
    await request("/organizations", "POST", {
      name: "Recette audit",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
    roleIds: [],
  });
  await request("/catalogs", "POST", {
    name: "Opérations",
    description: "",
    icon: "Folder",
    libraryKeys: ["diagram"],
  });
  const gone = (
    await request("/catalogs", "POST", {
      name: "Brouillons",
      description: "",
      icon: "Folder",
      libraryKeys: ["diagram"],
    })
  ).id;
  await request(`/catalogs/${gone}`, "DELETE");
  await request("/roles", "POST", {
    name: "Responsable qualité",
    parentId: null,
  });
  // Kept forever for now, so that an event of last year is still there to be removed.
  await request("/audit-retention", "PUT", { days: 0 });
  await admin.query(
    "INSERT INTO audit_events(org_id,actor_id,action,resource_id,resource_name,actor_name,created_at) VALUES($1,$2,'catalog.created',$1,'Catalogue de l’an dernier','Camille Responsable',now()-interval '400 days')",
    [organization, users[0].user.id],
  );
  await request("/organization", "PUT", { name: "Recette journal d’audit" });
  await app.listen({ host: "127.0.0.1", port: 8217 });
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
    page.on("pageerror", (e) => errors.push(e.message));
    return page;
  };
  await mkdir(captures, { recursive: true });
  const page = await open(users[0]);
  // The audit log is a tab of the administration.
  await page.goto(`${origin}/#admin`);
  await page
    .getByRole("navigation", { name: "Administration", exact: true })
    .getByText("Journal d’audit", { exact: true })
    .click();
  await expect(page).toHaveURL(/#admin\/audit$/);
  await expect(
    page.getByRole("heading", { name: "Journal d’audit", exact: true }),
  ).toBeVisible();
  const table = page.getByRole("grid", {
    name: "Journal d’audit",
    exact: true,
  });
  for (const header of ["Date", "Utilisateur", "Action", "Élément concerné"])
    await expect(
      table.getByRole("columnheader", { name: header, exact: true }),
    ).toBeVisible();
  const rows = table
    .getByRole("row")
    .filter({ has: page.getByRole("gridcell") });
  // Newest first, in words: the last change is the renaming of the organization.
  await expect(rows.first()).toContainText("Organisation renommée");
  await expect(rows.first()).toContainText("Camille Responsable");
  await expect(rows.first()).toContainText("Recette journal d’audit");
  await expect(rows.filter({ hasText: "Utilisateur ajouté" })).toContainText(
    "Lou Terrain",
  );
  await expect(
    rows
      .filter({ hasText: "Catalogue créé" })
      .filter({ hasText: "Opérations" }),
  ).toHaveCount(1);
  // A deleted resource keeps the name it had.
  await expect(rows.filter({ hasText: "Catalogue supprimé" })).toContainText(
    "Brouillons",
  );
  await expect(table.getByText("Élément supprimé")).toHaveCount(0);
  await expect(rows.filter({ hasText: "Fonction enregistrée" })).toContainText(
    "Responsable qualité",
  );
  // No raw code is shown for a known action.
  await expect(table.getByText(/^[a-z-]+\.[a-z_.]+$/)).toHaveCount(0);
  await page.screenshot({
    path: resolve(captures, "desktop.png"),
    animations: "disabled",
  });
  // A row opens everything the event recorded, beside the list.
  await rows.first().click();
  const detail = page.getByRole("complementary", {
    name: "Détail de l’événement",
  });
  await expect(
    detail.getByRole("heading", { name: "Organisation renommée" }),
  ).toBeVisible();
  const fact = (name) =>
    detail
      .locator("dt", { hasText: new RegExp(`^${name}$`) })
      .locator("xpath=following-sibling::dd[1]");
  await expect(fact("Code de l’action")).toHaveText("organization.updated");
  await expect(fact("Adresse e-mail")).toHaveText(users[0].user.email);
  await expect(fact("Identifiant du compte")).toHaveText(users[0].user.id);
  await expect(fact("Identifiant de l’élément")).toHaveText(organization);
  await expect(fact("Avant")).toHaveText("Recette audit");
  await expect(fact("Après")).toHaveText("Recette journal d’audit");
  await expect(detail.locator("dt", { hasText: /^(Avant|Après)$/ })).toHaveText(
    ["Avant", "Après"],
  );
  await expect(fact("Requête")).toHaveText("PUT /api/v1/organization");
  await expect(fact("Identifiant de requête")).toHaveText(/^[0-9a-f-]{36}$/);
  await expect(fact("Adresse IP")).toHaveText("127.0.0.1");
  await expect(fact("Navigateur ou client")).not.toBeEmpty();
  await page.screenshot({
    path: resolve(captures, "detail.png"),
    animations: "disabled",
  });
  await rows.filter({ hasText: "Utilisateur ajouté" }).click();
  await expect(fact("Niveau")).toHaveText("member");
  await expect(fact("Requête")).toHaveText("POST /api/v1/members");
  // An event older than this feature says so instead of showing empty lines.
  await rows.filter({ hasText: "Catalogue de l’an dernier" }).click();
  await expect(detail.getByText("Origine non enregistrée")).toBeVisible();
  await detail
    .getByRole("button", { name: "Fermer Détail de l’événement" })
    .click();
  await expect(detail).toHaveCount(0);
  // Filters run on the server.
  const total = await rows.count();
  await page.getByLabel("Catégorie", { exact: true }).selectOption("catalog");
  await expect(rows).toHaveCount(4);
  await page.getByLabel("Catégorie", { exact: true }).selectOption("");
  await expect(rows).toHaveCount(total);
  const search = page.getByRole("searchbox", {
    name: "Rechercher un utilisateur ou un élément",
  });
  await search.fill("personne");
  await expect(page.getByText("Aucun événement.")).toBeVisible();
  await search.fill("brouillons");
  await expect(rows).toHaveCount(2);
  await search.fill("camille");
  await expect(rows).toHaveCount(total);
  await search.fill("");
  // Retention: no limit so far; thirty days removes the event of last year, for good.
  // It opens in the panel on the right, from the page bar.
  await page
    .getByRole("button", { name: "Conservation du journal", exact: true })
    .click();
  const retention = page.getByRole("complementary", {
    name: "Conservation du journal",
    exact: true,
  });
  await expect(
    retention.getByText("Les événements sont conservés sans limite de durée."),
  ).toBeVisible();
  const days = retention.getByLabel("Durée de conservation (jours)");
  await expect(days).toHaveValue("0");
  await days.fill("30");
  await retention.getByRole("button", { name: "Enregistrer" }).click();
  await expect(
    retention.getByText("Les événements sont conservés 30 jours."),
  ).toBeVisible();
  await expect(rows.first()).toContainText(
    "Durée de conservation du journal modifiée",
  );
  await expect(
    rows.filter({ hasText: "Catalogue de l’an dernier" }),
  ).toHaveCount(0);
  await expect(rows).toHaveCount(total);
  await page.screenshot({
    path: resolve(captures, "retention.png"),
    animations: "disabled",
  });
  await rows.first().click();
  await expect(retention).toHaveCount(0);
  await expect(fact("Avant")).toHaveText("0");
  await expect(fact("Après")).toHaveText("30");
  await detail
    .getByRole("button", { name: "Fermer Détail de l’événement" })
    .click();
  // Export: a spreadsheet file of the filtered events, and a trace of the export itself.
  await page
    .getByLabel("Catégorie", { exact: true })
    .selectOption("organization");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Exporter", exact: true }).click(),
  ]);
  assert.match(
    download.suggestedFilename(),
    /^journal-audit-\d{4}-\d{2}-\d{2}\.csv$/,
  );
  const csv = await readFile(await download.path(), "utf8");
  assert.equal(csv.charCodeAt(0), 0xfeff);
  const lines = csv.slice(1).split("\r\n");
  assert.equal(
    lines[0],
    [
      "Numéro",
      "Date et heure",
      "Utilisateur",
      "Adresse e-mail",
      "Identifiant du compte",
      "Action",
      "Code de l’action",
      "Élément concerné",
      "Identifiant de l’élément",
      "Détail du changement",
      "Requête",
      "Identifiant de requête",
      "Adresse IP",
      "Navigateur ou client",
    ]
      .map((v) => `"${v}"`)
      .join(";"),
  );
  const renamed = lines.find((line) => line.includes('"organization.updated"'));
  assert.ok(renamed, csv);
  for (const part of [
    '"Organisation renommée"',
    '"Camille Responsable"',
    `"${users[0].user.email}"`,
    '"Avant: Recette audit | Après: Recette journal d’audit"',
    '"PUT /api/v1/organization"',
    '"127.0.0.1"',
  ])
    assert.ok(renamed.includes(part), `${part}: ${renamed}`);
  // Only the filtered family, and never a formula a spreadsheet would run.
  assert.ok(
    lines
      .slice(1)
      .every((line) => /"(organization|audit)\.[a-z.-]+"/.test(line)),
    csv,
  );
  await page.getByLabel("Catégorie", { exact: true }).selectOption("");
  await expect(rows.first()).toContainText("Journal exporté");
  await rows.first().click();
  await expect(fact("Catégorie")).toHaveText("organization");
  await expect(fact("Nombre d’événements")).toHaveText(
    String(lines.length - 1),
  );
  await detail
    .getByRole("button", { name: "Fermer Détail de l’événement" })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "mobile.png"),
    animations: "disabled",
  });
  // A member neither sees the section nor reaches it by its address.
  const member = await open(users[1]);
  await member.goto(`${origin}/#settings`);
  await expect(
    member.getByRole("navigation", {
      name: "Paramètres de l’outil",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    member.getByText("Journal d’audit", { exact: true }),
  ).toHaveCount(0);
  await member.goto(`${origin}/#admin/audit`);
  await expect(
    member.getByText(
      "Cette rubrique est réservée aux administrateurs de l’organisation.",
    ),
  ).toBeVisible();
  await expect(member.locator(".audit-list")).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log(
    "Audit log browser passed: section for administrators, worded actions, names kept after deletion, event details with origin and changes, filters, retention with purge, CSV export and its trace, mobile, hidden from members.",
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "audit_events",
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
    users.map((u) => u.user.id),
  ]);
  await admin.end();
}
