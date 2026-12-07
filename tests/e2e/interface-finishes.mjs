import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// Interface finishes.
// Field feedback columns filled, a forbidden page that leads back, a category
// contributor who imports into their category, no repeated level label in a row.
// Run: python3 scripts/test-workspace.py --interface-finishes-browser
const database = createDatabase(process.env.TEST_DATABASE_URL);
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `finish-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  lea = session("Léa Lectrice"),
  hugo = session("Hugo Contributeur");
const people = [owner, lea, hugo];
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
        const found = people.find(
          (p) => cookie === `scalengi_session=${p.user.id}`,
        );
        if (!found) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return found;
      },
      instanceAdmin: (value) => value.user.id === owner.user.id,
    },
  },
);
let organization, browser;
async function call(path, method = "GET", payload, as = owner) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${as.user.id}`,
      origin,
      "x-csrf-token": as.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}
async function request(path, method = "GET", payload, as = owner) {
  const response = await call(path, method, payload, as);
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const captures = resolve("reports/screenshots/interface-finishes");
const shot = (target, name) =>
  target.screenshot({
    path: resolve(captures, `${name}.png`),
    animations: "disabled",
  });
try {
  await database.ready();
  for (const person of people)
    await request("/workspace", "GET", undefined, person);
  organization = (
    await request("/organizations", "POST", {
      name: "Interface finishes",
      metamodel: "empty",
    })
  ).id;
  const { roles } = await request("/access-roles");
  const viewer = roles.find((r) => r.systemKey === "viewer").id;
  const member = roles.find((r) => r.systemKey === "member").id;
  for (const [person, accessRoleId] of [
    [lea, viewer],
    [hugo, member],
  ])
    await request("/members", "POST", {
      email: person.user.email,
      role: "member",
      accessRoleId,
    });
  const catalog = (
    await request("/catalogs", "POST", { name: "Processus métier" })
  ).id;
  const hidden = (await request("/catalogs", "POST", { name: "Direction" })).id;
  const realiser = (
    await request(`/catalogs/${catalog}/categories`, "POST", {
      name: "Réaliser",
    })
  ).id;
  await request(`/catalogs/${catalog}/categories`, "POST", {
    name: "Supporter",
  });
  await request(`/catalogs/${catalog}/category-permissions`, "POST", {
    categoryId: realiser,
    userId: hugo.user.id,
    roleId: null,
    permission: "edit",
  });
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: lea.user.id,
    roleId: null,
    permission: "view",
  });
  const entry = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traiter une commande client",
      categoryId: realiser,
      status: "active",
    })
  ).id;
  await request("/feedbacks", "POST", {
    id: randomUUID(),
    processId: entry,
    elementId: null,
    content: "Le bon de commande arrive sans référence client",
  });

  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (person) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "fr-FR",
    });
    await context.addCookies([
      {
        name: "scalengi_session",
        value: person.user.id,
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  };

  // Field feedback: the text and the diagram show in their columns.
  const page = await open(owner);
  await page.goto(`${origin}/#feedbacks`);
  const text = page.getByText(
    "Le bon de commande arrive sans référence client",
  );
  await expect(text).toBeVisible();
  const width = await text.evaluate(
    (node) => node.getBoundingClientRect().width,
  );
  assert.ok(width > 100, `feedback text width ${width}`);
  await expect(
    page.getByRole("link", { name: "Traiter une commande client" }).first(),
  ).toBeVisible();
  await shot(page, "01-remontees-terrain");

  // In a category row, first-level cards repeat no level label.
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  await expect(
    page.locator(".process-card", { hasText: "Traiter une commande client" }),
  ).toBeVisible();
  await expect(page.locator(".process-card-level")).toHaveCount(0);

  // A catalogue that is not open says so and leads back.
  const reader = await open(lea);
  await reader.goto(`${origin}/#catalogs/${hidden}`);
  await expect(
    reader.getByText("Ce contenu ne vous est pas accessible."),
  ).toBeVisible();
  await expect(
    reader.getByRole("link", { name: "Retour aux catalogues" }),
  ).toBeVisible();
  await expect(reader.getByRole("button", { name: "Réessayer" })).toHaveCount(
    0,
  );
  await shot(reader, "02-page-refusee");

  // Hugo imports into his category.
  const contributor = await open(hugo);
  await contributor.goto(`${origin}/#processes?catalogId=${catalog}`);
  await contributor
    .getByRole("button", { name: "Créer un schéma" })
    .first()
    .click();
  await contributor.getByRole("button", { name: /Importer un schéma/ }).click();
  await expect(contributor.getByLabel("Format")).toBeVisible();
  await shot(contributor, "03-import-contributeur");
  assert.deepEqual(errors, []);
  console.log("Interface finishes browser check passed.");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}
