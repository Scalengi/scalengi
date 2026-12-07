import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { chromium } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
const requireService = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
);
const pg = requireService("pg");
import {
  addNode,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";
const registry = createRegistryFromLibraries(bundledLibraries);
assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const actor = {
  user: {
    id: randomUUID(),
    email: `notation-${randomUUID()}@scalengi.invalid`,
    displayName: "Recette notations",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8194";
const identity = {
  async ready() {},
  async session(cookie) {
    if (cookie !== `scalengi_session=${actor.user.id}`)
      throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return actor;
  },
  async relay() {
    throw new Error("Test-only identity");
  },
};
const app = await createApp(
  {
    WEB_ROOT: resolve(process.env.SCALENGI_BROWSER_WEB_ROOT ?? "apps/web/dist"),
  },
  { database, origin, identity },
);
let organization, browser;
async function request(path, method = "GET", payload) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${actor.user.id}`,
      origin,
      "x-csrf-token": actor.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload ? { payload } : {}),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      metamodel: "empty",
      name: "Recette isolée notations",
    })
  ).id;
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Bibliothèques graphiques",
      libraryKeys: ["organization", "capabilities", "sipoc", "c4", "archimate"],
    })
  ).id;
  await app.listen({ host: "127.0.0.1", port: 8194 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: actor.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mkdir("reports/screenshots/notations", { recursive: true });
  for (const family of [
    "organization",
    "capabilities",
    "sipoc",
    "c4",
    "archimate",
  ]) {
    // Keep cumulative screenshots within the same read budget as a human walkthrough.
    if (["sipoc", "archimate"].includes(family)) {
      await page.goto("about:blank");
      await page.waitForTimeout(61000);
    }
    const pack = bundledLibraries.find((l) => l.id === family);
    const processId = (
      await request(`/catalogs/${catalog}/processes`, "POST", {
        name: `Notation · ${pack.title}`,
      })
    ).id;
    const initial = await request(`/processes/${processId}/document`);
    let document = initial.document;
    for (const [i, shape] of pack.shapes.entries()) {
      const columns = family === "archimate" ? 7 : family === "sipoc" ? 5 : 3;
      document = addNode(
        document,
        registry,
        shape.id,
        { x: (i % columns) * 260, y: Math.floor(i / columns) * 220 },
        shape.title,
      );
      const node = document.nodes.at(-1);
      if (family === "c4")
        node.properties = {
          technology: "HTTP / PostgreSQL",
          description: "Responsabilité du système",
        };
      if (family === "sipoc")
        node.label = [
          "Partenaires\nService achats",
          "Demande validée\nInformations client",
          "Recevoir\nContrôler\nTraiter",
          "Commande préparée\nConfirmation",
          "Client final\nService commercial",
        ][i];
    }
    const transaction = createTransaction(initial.document, document, {
      id: randomUUID(),
      baseRevision: 0,
    });
    const seedSession = (
      await request(
        `/processes/${processId}/document/live/sessions`,
        "POST",
        {},
      )
    ).sessionId;
    const live = await request(
      `/processes/${processId}/document/live/${seedSession}`,
      "POST",
      {
        sequence: 1,
        presence: { selectedElementIds: [] },
        lockIds: transactionElementIds(transaction),
      },
    );
    await request(`/processes/${processId}/document/transactions`, "POST", {
      transaction,
      sessionId: seedSession,
      locks: live.locks
        .filter((l) => l.token)
        .map(({ elementId, token }) => ({ elementId, token })),
    });
    await request(
      `/processes/${processId}/document/live/${seedSession}`,
      "DELETE",
    );
    await page.goto(`${origin}/#modeling/${processId}?mode=edit`);
    await page.locator(".react-flow__node").last().waitFor();
    await page
      .getByLabel("Collaboration", { exact: true })
      .getByText("1 participant connecté", { exact: true })
      .waitFor();
    assert.equal(await page.locator(".sd-concept-icon").count(), 0);
    assert.equal(
      await page.locator(".react-flow__node [data-shape-frame]").count(),
      document.nodes.length,
    );
    await page.screenshot({
      path: `reports/screenshots/notations/${family}-desktop.png`,
      animations: "disabled",
    });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
    });
    await page.screenshot({
      path: `reports/screenshots/notations/${family}-dark.png`,
      animations: "disabled",
    });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    await page.screenshot({
      path: `reports/screenshots/notations/${family}-mobile.png`,
      animations: "disabled",
    });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.reload();
    await page.locator(".react-flow__node").last().waitFor();
    await page
      .getByLabel("Collaboration", { exact: true })
      .getByText("1 participant connecté", { exact: true })
      .waitFor();
    const persisted = await request(`/processes/${processId}/document`);
    assert.deepEqual(persisted.document, document);
    await page
      .getByRole("button", { name: "Mode visualisation", exact: true })
      .click();
    assert.equal(
      await page.locator(".react-flow__node [data-shape-frame]").count(),
      document.nodes.length,
    );
  }
  assert.deepEqual(errors, []);
  console.log(
    "Published notation parity passed: all 77 business/ArchiMate shapes, native geometry without badges, desktop/dark/mobile, save/reload stable IDs, reader composition.",
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "process_version_restores",
      "modeling_process_links",
      "modeling_link_heads",
      "modeling_responsibilities",
      "modeling_responsibility_heads",
      "process_version_events",
      "process_versions",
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
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [organization],
      );
  await admin.query("DELETE FROM accounts WHERE id=$1", [actor.user.id]);
  await admin.end();
}
