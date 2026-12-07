// the "Flux OData" section of the tool settings (feed address,
// token created once, list, revoke) and the block of the catalog settings, then the feed read with that token
// the way a BI tool does: service document, $metadata, every page, Basic authentication.
// Captures in reports/screenshots/odata-feed (light, dark, mobile).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const requireService = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
);
const pg = requireService("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL);
const admin = new pg.Pool({
  connectionString: process.env.TEST_ADMIN_DATABASE_URL,
});
const administrator = {
  user: {
    id: randomUUID(),
    email: `odata-feed-${randomUUID()}@scalengi.invalid`,
    displayName: "Camille Analyste",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const port = 8219;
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
        if (cookie !== `scalengi_session=${administrator.user.id}`)
          throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return administrator;
      },
      async relay() {
        throw new Error("Test-only identity");
      },
    },
  },
);
const captures = resolve("reports/screenshots/odata-feed");
let organization, browser;
async function request(path, method = "GET", payload) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${administrator.user.id}`,
      origin,
      "x-csrf-token": administrator.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload ? { payload } : {}),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
async function pageFor(options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: "fr-FR",
    permissions: ["clipboard-read", "clipboard-write"],
    ...options,
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: administrator.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    throw error;
  });
  return page;
}
const shot = (page, name) =>
  page.screenshot({ animations: "disabled", path: `${captures}/${name}.png` });
async function openAccount(page) {
  await page.goto(`${origin}/#processes`);
  await page.locator("summary[data-account-anchor]").click();
  await page.getByRole("button", { name: "Mon compte", exact: true }).click();
  return page.locator("dialog.account-settings-window");
}
/** The tokens are a list; a token is created and revoked in the panel on the right. */
async function openFeedSettings(page) {
  await page.goto(`${origin}/#settings/odata`);
  const block = page.locator(".settings-surface");
  await block.getByRole("heading", { name: "Flux OData" }).waitFor();
  return block;
}
/** The feed as a BI tool reads it: no cookie, Basic authentication, links as given. */
async function readFeed(token, root) {
  const authorization = `Basic ${Buffer.from(`analyste:${token}`).toString("base64")}`;
  const get = async (url) => {
    const response = await fetch(url, {
      headers: { authorization, accept: "application/json" },
    });
    assert.equal(response.status, 200, url);
    assert.equal(response.headers.get("odata-version"), "4.0");
    return response;
  };
  const service = await (await get(root)).json();
  const metadata = await (await get(`${root}$metadata`)).text();
  const sets = {};
  for (const entry of service.value) {
    assert.ok(metadata.includes(`<EntitySet Name="${entry.name}"`));
    sets[entry.name] = [];
    let next = root + entry.url;
    while (next) {
      const page = await (await get(next)).json();
      sets[entry.name].push(...page.value);
      next = page["@odata.nextLink"];
    }
  }
  return sets;
}
try {
  await mkdir(captures, { recursive: true });
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      name: "Thermalis",
      metamodel: "empty",
    })
  ).id;
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Processus métier",
      libraryKeys: [],
      levelLabels: ["Catégorie", "Groupe de processus", "Processus"],
      showNumbering: true,
    })
  ).id;
  const rows = {};
  for (const name of ["Piloter", "Réaliser"])
    rows[name] = (
      await request(`/catalogs/${catalog}/categories`, "POST", { name })
    ).id;
  const ids = {};
  async function diagram(name, row, parent) {
    ids[name] = (
      await request(`/catalogs/${catalog}/processes`, "POST", {
        name,
        description: `Description de « ${name} ».`,
        categoryId: row ? rows[row] : null,
        parentId: parent ? ids[parent] : null,
        status: "active",
      })
    ).id;
  }
  await diagram("Piloter la performance", "Piloter");
  await diagram(
    "Revue mensuelle de performance",
    null,
    "Piloter la performance",
  );
  await diagram("Délivrer les produits", "Réaliser");
  await diagram("Gérer les commandes", null, "Délivrer les produits");
  await diagram("Traiter une commande client", null, "Gérer les commandes");
  // Enough diagrams for a second server page.
  await admin.query(
    "INSERT INTO processes(org_id,catalog_id,id,owner_id,name,status) SELECT $1,$2,gen_random_uuid(),$3,'Instruction '||lpad(i::text,3,'0'),'draft' FROM generate_series(1,510) i",
    [organization, catalog, administrator.user.id],
  );
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });

  // 1. Mon compte has neither the feed tokens nor the display name.
  const page = await pageFor();
  const account = await openAccount(page);
  await expect(
    account.getByRole("heading", { name: "Apparence" }),
  ).toBeVisible();
  await expect(
    account.getByRole("heading", { name: "Flux OData" }),
  ).toHaveCount(0);
  await expect(
    account.getByRole("textbox", { name: "Nom affiché" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog.account-settings-window")).toHaveCount(0);

  // Paramètres de l'outil › Flux OData: address of every catalog, no token yet.
  await page.goto(`${origin}/#settings/organization`);
  await page
    .getByRole("navigation", { name: "Paramètres de l’outil" })
    .getByRole("button", { name: "Flux OData" })
    .click();
  await expect(page).toHaveURL(/#settings\/odata$/);
  let block = await openFeedSettings(page);
  await expect(
    block.getByRole("textbox", {
      name: /^Adresse du flux, tous les catalogues/,
    }),
  ).toHaveValue(`${origin}/odata/v1/`);
  await expect(block.getByText("Aucun jeton pour l’instant.")).toBeVisible();

  // 2. Create a token: shown once in its panel, copied, then listed without its secret.
  await block
    .getByRole("button", { name: "Créer un jeton", exact: true })
    .first()
    .click();
  const creation = block.getByRole("complementary", {
    name: "Créer un jeton",
    exact: true,
  });
  await creation
    .getByRole("textbox", { name: "Nom du jeton" })
    .fill("Power BI direction");
  await creation.getByRole("combobox", { name: "Durée" }).selectOption("90");
  await creation
    .getByRole("button", { name: "Créer un jeton", exact: true })
    .click();
  const tokenPanel = block.getByRole("complementary", {
    name: "Power BI direction",
    exact: true,
  });
  const secretField = tokenPanel.getByRole("textbox", {
    name: /^Nouveau jeton/,
  });
  await expect(secretField).toHaveValue(/^sgo_[0-9a-f]{64}$/);
  const token = await secretField.inputValue();
  await tokenPanel.getByRole("button", { name: "Copier" }).click();
  await expect(tokenPanel.getByRole("button", { name: "Copié" })).toBeVisible();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    token,
  );
  const listed = block.getByRole("row", { name: /Power BI direction/ }).first();
  await expect(listed).toBeVisible();
  await expect(
    listed.getByText(`${token.slice(0, 8)}…`, { exact: false }),
  ).toBeVisible();
  await block.getByText("Se connecter depuis Excel ou Power BI").click();
  await block.screenshot({
    animations: "disabled",
    path: `${captures}/reglages-flux.png`,
  });

  // 3. The feed with that token, like a BI tool: three tables, every page.
  const sets = await readFeed(token, `${origin}/odata/v1/`);
  assert.equal(sets.Catalogs.length, 1);
  assert.equal(sets.Categories.length, 2);
  assert.equal(sets.Diagrams.length, 515);
  const order = sets.Diagrams.find(
    (d) => d.name === "Traiter une commande client",
  );
  assert.deepEqual(
    [order.level, order.levelLabel, order.hierarchyNumber],
    [3, "Processus", "2.1.1"],
  );
  const scoped = await readFeed(
    token,
    `${origin}/odata/v1/catalog/${catalog}/`,
  );
  assert.equal(scoped.Diagrams.length, 515);

  // 4. Catalog settings, General tab: address of this catalog.
  await page.goto(`${origin}/#settings/catalogs`);
  await page
    .getByRole("button", { name: /Processus métier/ })
    .first()
    .click();
  const address = page.getByRole("textbox", {
    name: /^Adresse du flux de ce catalogue/,
  });
  await expect(address).toHaveValue(`${origin}/odata/v1/catalog/${catalog}/`);
  await address.scrollIntoViewIfNeeded();
  await shot(page, "reglages-catalogue-flux");

  // 5. Revoke: the list says so and the feed refuses the token.
  block = await openFeedSettings(page);
  await block
    .getByRole("row", { name: /Power BI direction/ })
    .first()
    .click();
  const revoked = block.getByRole("complementary", {
    name: "Power BI direction",
    exact: true,
  });
  await expect(
    revoked.getByRole("textbox", { name: /^Nouveau jeton/ }),
  ).toHaveCount(0);
  await revoked
    .getByRole("button", { name: "Révoquer le jeton Power BI direction" })
    .click();
  // Asked first, in the panel itself.
  await revoked
    .getByRole("alert")
    .getByRole("button", { name: "Révoquer", exact: true })
    .click();
  await expect(
    block
      .getByRole("row", { name: /Power BI direction/ })
      .first()
      .getByText(/révoqué/),
  ).toBeVisible();
  const refused = await fetch(`${origin}/odata/v1/Diagrams`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(refused.status, 401);
  assert.match(
    refused.headers.get("www-authenticate") ?? "",
    /Basic realm="Scalengi OData"/,
  );

  // 6. Dark theme and phone.
  const dark = await pageFor({ colorScheme: "dark" });
  await request("/preferences", "PUT", {
    ...(await request("/workspace")).preferences,
    theme: "dark",
  });
  const darkBlock = await openFeedSettings(dark);
  await darkBlock.screenshot({
    animations: "disabled",
    path: `${captures}/reglages-flux-sombre.png`,
  });
  await request("/preferences", "PUT", {
    ...(await request("/workspace")).preferences,
    theme: "light",
  });
  const phone = await pageFor({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const phoneBlock = await openFeedSettings(phone);
  await phoneBlock.screenshot({
    animations: "disabled",
    path: `${captures}/reglages-flux-mobile.png`,
  });
  console.log("OData feed recipe passed");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization) {
    for (const table of [
      "odata_feed_tokens",
      "audit_events",
      "processes",
      "categories",
      "catalogs",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [organization],
      );
  }
  await admin.query("DELETE FROM accounts WHERE id=$1", [
    administrator.user.id,
  ]);
  await admin.end();
}
