// Compact Field feedback list, one row per feedback, "Schéma" column.
// Run: SCALENGI_FEEDBACK_LIST_CAPTURES=before|after python3 scripts/test-workspace.py --feedback-list-browser
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
import {
  addNode,
  createRegistryFromLibraries,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";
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
    email: `feedback-list-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const origin = "http://127.0.0.1:8205";
const phase = process.env.SCALENGI_FEEDBACK_LIST_CAPTURES ?? "after";
const captures = resolve("reports/screenshots/feedback-list");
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
      name: "Recette liste des remontées",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
    roleIds: [],
  });
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Opérations",
      description: "",
      icon: "Folder",
      libraryKeys: ["diagram"],
    })
  ).id;
  const registry = createRegistryFromLibraries(bundledLibraries);
  const schemas = {};
  for (const [name, label] of [
    ["Traitement des commandes", "Réception"],
    ["Architecture applicative", "Portail client"],
    ["Cycle de remplissage", "Étape 3"],
  ]) {
    let document = {
      schemaVersion: 1,
      id: randomUUID(),
      title: name,
      nodes: [],
      edges: [],
    };
    document = addNode(
      document,
      registry,
      "core:activity",
      { x: 100, y: 100 },
      label,
    );
    schemas[name] = {
      id: (
        await request(`/catalogs/${catalog}/processes/import`, "POST", {
          requestId: randomUUID(),
          name,
          document,
        })
      ).id,
      node: document.nodes[0].id,
    };
    await request(`/processes/${schemas[name].id}/permissions`, "POST", {
      userId: users[1].user.id,
      roleId: null,
      permission: "view",
    });
    // Readers give feedback on the published diagram, never on the draft work.
    const processId = schemas[name].id,
      heads = await request(`/processes/${processId}/versions`),
      ctx = await request(`/processes/${processId}/context`),
      snapshot = await request(`/processes/${processId}/document`);
    const version = (
      await request(`/processes/${processId}/versions`, "POST", {
        requestId: randomUUID(),
        responsibilityRevision: heads.responsibilityRevision,
        linkRevision: heads.linkRevision,
        processVersion: ctx.process.version,
        documentRevision: snapshot.revision,
      })
    ).id;
    const detail = await request(`/processes/${processId}/versions/${version}`);
    await request(
      `/processes/${processId}/versions/${version}/transitions`,
      "POST",
      {
        action: "publish",
        stateVersion: detail.version.stateVersion,
        reason: "",
      },
    );
  }
  const seed = [
    [
      "Traitement des commandes",
      true,
      "La réception des commandes urgentes passe par trois validations successives, ce qui retarde le départ des colis de près d’une journée en période de pointe.",
      2,
      "in_review",
      true,
    ],
    [
      "Traitement des commandes",
      false,
      "Préciser qui valide les commandes au-delà de 10 000 €.",
      0,
      "new",
      false,
    ],
    [
      "Architecture applicative",
      true,
      "Le portail client appelle encore l’ancien service de facturation ; à mettre à jour sur le schéma.",
      1,
      "resolved",
      false,
    ],
    [
      "Architecture applicative",
      false,
      "Il manque le flux vers l’entrepôt de données.",
      0,
      "new",
      false,
    ],
    [
      "Cycle de remplissage",
      true,
      "L’étape 3 ne décrit pas l’arrêt d’urgence demandé par la maintenance.",
      3,
      "new",
      false,
    ],
    [
      "Cycle de remplissage",
      false,
      "Merci pour la mise à jour, le schéma correspond au terrain.",
      0,
      "resolved",
      false,
    ],
  ];
  for (const [
    schema,
    onElement,
    content,
    replies,
    status,
    highlighted,
  ] of seed) {
    const { id } = await request(
      "/feedbacks",
      "POST",
      {
        id: randomUUID(),
        processId: schemas[schema].id,
        elementId: onElement ? schemas[schema].node : null,
        content,
      },
      users[1],
    );
    for (let i = 0; i < replies; i++)
      await request(`/feedbacks/${id}/replies`, "POST", {
        id: randomUUID(),
        parentId: id,
        content: `Réponse ${i + 1}`,
      });
    await request(`/feedbacks/${id}/vote`, "PUT", { vote: "up" });
    if (status !== "new" || highlighted) {
      const t = (await request(`/feedbacks/${id}`)).thread;
      await request(`/feedbacks/${id}/treatment`, "PUT", {
        expectedVersion: t.version,
        status,
        highlighted,
        archived: false,
      });
    }
  }
  await app.listen({ host: "127.0.0.1", port: 8205 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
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
  page.on("pageerror", (e) => errors.push(e.message));
  await mkdir(captures, { recursive: true });
  // Home panel "Feedbacks récents": one compact entry per comment, its schema always shown.
  await page.goto(`${origin}/#home`);
  const recent = page.locator("section.dashboard-panel").filter({
    has: page.getByRole("heading", {
      name: "Feedbacks récents",
      exact: true,
    }),
  });
  await expect(
    recent.locator(
      phase === "after"
        ? ".recent-feedbacks li"
        : '.recent-feedbacks > a[href^="#feedbacks/"]',
    ),
  ).toHaveCount(4);
  await recent.screenshot({
    path: resolve(captures, `${phase}-home-recent.png`),
    animations: "disabled",
  });
  if (phase === "after") {
    await expect(
      recent.getByText("Derniers commentaires laissés sur vos schémas"),
    ).toBeVisible();
    await expect(
      recent.locator(".recent-feedback-schema strong").first(),
    ).toHaveText(
      /Cycle de remplissage|Architecture applicative|Traitement des commandes/,
    );
    const entries = await recent
      .locator(".recent-feedbacks li")
      .evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
    assert.ok(
      entries.every((h) => h <= 72),
      `recent entry heights ${entries}`,
    );
    // Long comments stay on one line; the full path is on hover.
    await expect(recent.locator('a[title^="Opérations › "]')).toHaveCount(4);
  }
  await page.goto(`${origin}/#feedbacks`);
  await expect(
    page.getByRole("heading", { name: "Remontées terrain", exact: true }),
  ).toBeVisible();
  const table = page.getByRole("grid", {
    name: "Remontées terrain",
    exact: true,
  });
  await expect(table.getByRole("row")).toHaveCount(7);
  await page.screenshot({
    path: resolve(captures, `${phase}-desktop.png`),
    animations: "disabled",
  });
  if (phase === "after") {
    // One line per feedback: every body row keeps the height of a shared list row.
    const heights = await table
      .locator(".ag-row")
      .evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
    assert.ok(
      heights.every((h) => h <= 46),
      `row heights ${heights}`,
    );
    for (const header of [
      "Remontée",
      "Schéma",
      "Date",
      "Auteur",
      "Statut",
      "Votes",
      "Réponses",
    ])
      await expect(
        table.getByRole("columnheader", { name: header, exact: true }),
      ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "Processus", exact: true }),
    ).toHaveCount(0);
    // The full text stays reachable on hover.
    const long = seed[0][2];
    await expect(table.locator(`[title="${long}"]`)).toHaveCount(1);
    // The schema cell links to the schema itself.
    await expect(
      table.getByRole("link", { name: "Architecture applicative" }).first(),
    ).toHaveAttribute(
      "href",
      `#modeling/${schemas["Architecture applicative"].id}`,
    );
    // The element follows the schema; a feedback on the whole schema says so on hover.
    await expect(table.locator(".feedback-row-schema small")).toHaveCount(3);
    await expect(
      table.locator(
        '[title="Opérations › Cycle de remplissage › Feedback sur le schéma"]',
      ),
    ).toHaveCount(1);
    // Filters stay: status narrows the rows.
    await page.getByLabel("Filtrer par statut").selectOption("resolved");
    await expect(table.getByRole("row")).toHaveCount(3);
    await page.getByLabel("Filtrer par statut").selectOption("all");
    await expect(table.getByRole("row")).toHaveCount(7);
  }
  // Opening a row shows the discussion on the right, as before.
  await table
    .getByRole("row")
    .filter({ hasText: "Le portail client appelle" })
    .click();
  const thread = page.getByRole("region", { name: "Discussion du feedback" });
  await expect(thread).toBeVisible();
  await expect(thread.getByText("Réponse 1", { exact: true })).toBeVisible();
  await page.screenshot({
    path: resolve(captures, `${phase}-desktop-detail.png`),
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Fermer la discussion", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  await page.screenshot({
    path: resolve(captures, `${phase}-mobile.png`),
    animations: "disabled",
  });
  if (phase === "after") {
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    const heights = await table
      .locator(".ag-row")
      .evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
    assert.ok(
      heights.every((h) => h <= 46),
      `mobile row heights ${heights}`,
    );
  }
  await table
    .getByRole("row")
    .filter({ hasText: "Le portail client appelle" })
    .click();
  await expect(thread).toBeVisible();
  await page.screenshot({
    path: resolve(captures, `${phase}-mobile-detail.png`),
    animations: "disabled",
  });
  assert.deepEqual(errors, []);
  console.log(
    `Feedback list browser passed (${phase}): one row per feedback, home panel with schema, Schéma column and link, hover text, status filter, detail panel, desktop and mobile.`,
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "saved_reports",
      "audit_events",
      "process_version_events",
      "process_versions",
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
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
}
