import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// The demonstration organization
// shows published diagrams, one version waiting in a circuit with « Valider la version »,
// and the Applications attributes in groups.
// Run: python3 scripts/test-workspace.py --demo-statuses-browser
const database = createDatabase(process.env.TEST_DATABASE_URL);
const owner = {
  user: {
    id: randomUUID(),
    email: `demost-${randomUUID()}@scalengi.invalid`,
    displayName: "Claire Administratrice",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8345);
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
        if (cookie !== `scalengi_session=${owner.user.id}`)
          throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return owner;
      },
      instanceAdmin: () => true,
    },
  },
);
let organization, browser;
async function request(path, method = "GET", payload) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${owner.user.id}`,
      origin,
      "x-csrf-token": owner.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const captures = resolve("reports/screenshots/demo-statuses");
const shot = (page, name) =>
  page.screenshot({
    path: resolve(captures, `${name}.png`),
    animations: "disabled",
  });
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      name: "Thermalis Industries",
      demo: true,
    })
  ).id;
  const { catalogs } = await request("/catalogs");
  const bpmn = catalogs.find((c) => c.name === "Processus métier");
  const { processes } = await request(`/catalogs/${bpmn.id}`);
  const waiting = processes.find((p) => p.name === "Traiter une panne machine");
  assert.equal(waiting.status, "review");
  const { inventories } = await request("/inventories");
  const applications = inventories.find((i) => i.name === "Applications");
  const { items } = await request(`/inventories/${applications.id}/objects`);
  const mes = items[0];

  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "fr-FR",
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: owner.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  // The catalogue shows its entries Actif, one in review.
  await page.goto(`${origin}/#catalogs/${bpmn.id}`);
  await page.getByText("Voir les schémas").first().click();
  await page.getByRole("button", { name: "Tout", exact: true }).click();
  await page.waitForTimeout(1000);
  await shot(page, "01-catalogue-publie");
  await expect(
    page.getByText("Traiter une panne machine").first(),
  ).toBeVisible();
  await shot(page, "01-catalogue-publie");

  // The waiting version offers « Valider la version » to the validator.
  await page.goto(`${origin}/#modeling/${waiting.id}`);
  await page
    .getByRole("button", {
      name: "Validation du schéma · Une décision vous attend",
    })
    .click();
  await expect(
    page.getByRole("list", { name: "Circuit de validation" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Examiner la proposition", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Valider la version" }).first(),
  ).toBeVisible();
  await shot(page, "02-version-a-valider");

  // An application shows its attributes in groups.
  await page.goto(`${origin}/#inventory/${applications.id}/${mes.id}`);
  await expect(
    page.getByText("Cycle de vie", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Hébergement et coûts", { exact: true }).first(),
  ).toBeVisible();
  await shot(page, "03-groupes-applications");
  assert.deepEqual(errors, []);
  console.log("Demo statuses browser check passed.");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}
