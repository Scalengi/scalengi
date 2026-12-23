import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

// An OData feed drives an inventory created by hand in an empty
// organization. Connecting replaces its attributes and items after a confirmation;
// the inventory is then read-only and follows the feed at every synchronization.
assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL);
const admin = new pg.Pool({
  connectionString: process.env.TEST_ADMIN_DATABASE_URL,
});

// Fake OData v4 service with Basic authentication (obviously fake credentials).
const login = "lecteur",
  password = "fake-odata-pass-for-recipe";
const expected =
  "Basic " + Buffer.from(`${login}:${password}`).toString("base64");
let rows = [
  { Code: "APP-01", Label: "CRM Ventes", Cost: 300, Active: true },
  { Code: "APP-02", Label: "ERP Finance", Cost: 1200, Active: true },
  { Code: "APP-03", Label: "Wiki interne", Cost: 20, Active: false },
];
const metadata = `<?xml version="1.0" encoding="utf-8"?><edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices><Schema Namespace="Demo" xmlns="http://docs.oasis-open.org/odata/ns/edm"><EntityType Name="Application"><Key><PropertyRef Name="Code"/></Key><Property Name="Code" Type="Edm.String" Nullable="false"/><Property Name="Label" Type="Edm.String"/><Property Name="Cost" Type="Edm.Decimal"/><Property Name="Active" Type="Edm.Boolean"/></EntityType><EntityContainer Name="Container"><EntitySet Name="Applications" EntityType="Demo.Application"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`;
const service = createServer((request, response) => {
  const target = new URL(request.url, "http://127.0.0.1");
  if (request.headers.authorization !== expected) {
    response.writeHead(401);
    response.end();
    return;
  }
  if (target.pathname === "/odata/$metadata") {
    response.setHeader("content-type", "application/xml");
    response.end(metadata);
    return;
  }
  if (target.pathname === "/odata/Applications") {
    const skip = Number(target.searchParams.get("$skiptoken") ?? 0);
    const next =
      skip + 2 < rows.length
        ? {
            "@odata.nextLink": `Applications?$select=${target.searchParams.get("$select")}&$skiptoken=${skip + 2}`,
          }
        : {};
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({ value: rows.slice(skip, skip + 2), ...next }),
    );
    return;
  }
  response.writeHead(404);
  response.end();
});
service.listen(0, "127.0.0.1");
await once(service, "listening");
const serviceUrl = `http://127.0.0.1:${service.address().port}/odata/`;

const users = ["Alice Pilote"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `odata95-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const origin = "http://127.0.0.1:8295";
const app = await createApp(
  {
    WEB_ROOT: resolve("apps/web/dist"),
    ENV: {
      SCALENGI_ODATA_ALLOW_LOCAL: "1",
      SCALENGI_CONNECTOR_KEY:
        "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100",
    },
  },
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const session = users.find(
          (item) => cookie === `scalengi_session=${item.user.id}`,
        );
        if (!session) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return session;
      },
    },
  },
);
const captures = resolve("reports/screenshots/odata-source");
let organization, browser;
async function request(path, method = "GET", payload) {
  const user = users[0];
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
const inventory = randomUUID();
const attribute = (key, label, type, required = false) => ({
  id: randomUUID(),
  key,
  label,
  type,
  required,
});
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      name: "Atelier OData",
      metamodel: "empty",
    })
  ).id;
  await request(`/inventories/${inventory}`, "PUT", {
    expectedVersion: null,
    definition: {
      id: inventory,
      name: "Applications",
      description: "",
      icon: "boxes",
      color: "#2563eb",
      attributes: [
        attribute("title", "Nom", "text", true),
        attribute("cost", "Coût annuel", "number"),
        attribute("active", "En service", "boolean"),
        attribute("note", "Commentaire", "long_text"),
      ],
    },
  });
  // Two items entered by hand: « CRM Ventes » is in the feed, « Outil retiré » is not.
  for (const title of ["CRM Ventes", "Outil retiré"])
    await request(`/inventories/${inventory}/objects/${randomUUID()}`, "PUT", {
      expectedVersion: null,
      values: { title, note: "Saisi à la main" },
    });
  await app.listen({ host: "127.0.0.1", port: 8295 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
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
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mkdir(captures, { recursive: true });

  // Settings → Métamodèle → Applications → « Source OData ».
  const openSource = async () => {
    await page.goto(origin + `/#settings/metamodel?typeId=${inventory}`);
    await page.getByRole("button", { name: /^Source OData/ }).click();
    return page.getByRole("region", { name: "Source OData de Applications" });
  };
  let panel = await openSource();
  await panel.getByLabel("URL du service", { exact: true }).fill(serviceUrl);
  await panel
    .getByRole("combobox", { name: /^Authentification/ })
    .selectOption("basic");
  await panel.getByLabel("Identifiant", { exact: true }).fill(login);
  await panel
    .getByLabel("Mot de passe", { exact: true })
    .fill("mauvais-mot-de-passe");
  await panel.getByRole("button", { name: "Lire le service" }).click();
  await panel.getByText("Le service a refusé l’authentification").waitFor();
  await panel.getByLabel("Mot de passe", { exact: true }).fill(password);
  await panel.getByRole("button", { name: "Lire le service" }).click();
  // A single entity set is chosen with its declared key; no mapping to make by hand.
  await expect(
    panel.getByRole("combobox", { name: /^Ensemble d’entités/ }),
  ).toHaveValue("Applications");
  await expect(
    panel.getByRole("combobox", { name: /^Clé \(identifie/ }),
  ).toHaveValue("Code");
  await panel.getByRole("button", { name: "Aperçu", exact: true }).click();
  // The preview shows the attributes the inventory will take, then the rows.
  await panel
    .getByRole("heading", {
      name: "Attributs que l’inventaire prendra du flux",
    })
    .waitFor();
  await panel.getByRole("cell", { name: "ERP Finance" }).waitFor();
  await panel
    .getByRole("heading", {
      name: "Attributs que l’inventaire prendra du flux",
    })
    .scrollIntoViewIfNeeded();
  await page.screenshot({
    path: resolve(captures, "apercu-structure.png"),
    animations: "disabled",
  });
  // Connecting asks first, saying what is replaced.
  await panel.getByRole("button", { name: "Connecter le flux" }).click();
  const confirm = page.getByRole("dialog", {
    name: "Remplacer le contenu de Applications par le flux ?",
  });
  await confirm
    .getByText("Les 4 attributs et les 2 éléments actuels")
    .waitFor();
  await page.screenshot({
    path: resolve(captures, "confirmation-remplacement.png"),
    animations: "disabled",
  });
  await confirm.getByRole("button", { name: "Annuler" }).click();
  assert.equal(
    (await request(`/inventories/${inventory}/source`)).source,
    null,
    "Cancelling connects nothing",
  );
  await panel.getByRole("button", { name: "Connecter le flux" }).click();
  await confirm.getByRole("button", { name: "Remplacer et connecter" }).click();
  await panel
    .getByText("2 créés · 1 mis à jour · 1 supprimés")
    .waitFor({ timeout: 15000 });
  await expect(
    panel.getByLabel("Mot de passe", { exact: true }),
  ).toHaveAttribute("placeholder", /enregistré/);
  await panel
    .getByText("2 créés · 1 mis à jour · 1 supprimés")
    .evaluate((node) => node.scrollIntoView({ block: "end" }));
  await page.screenshot({
    path: resolve(captures, "historique.png"),
    animations: "disabled",
  });

  // The list: the feed's columns and rows, read-only, with the feed badge.
  await page.goto(origin + `/#inventory/${inventory}`);
  await page.getByText("CRM Ventes").waitFor();
  await page.getByText("Alimenté par un flux OData").waitFor();
  await expect(page.getByText("Outil retiré")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Nouvel objet" })).toHaveCount(
    0,
  );
  await expect(page.locator(".inventory-source-badge")).toHaveCount(3);
  await page.screenshot({
    path: resolve(captures, "liste-alimentee.png"),
    animations: "disabled",
  });
  await page.getByText("ERP Finance").click();
  const detail = page.locator(".inventory-detail");
  await detail
    .getByText("Cet élément vient du flux OData : il se modifie à la source")
    .waitFor();
  await expect(
    detail.getByRole("button", { name: "Enregistrer", exact: true }),
  ).toHaveCount(0);
  await detail.screenshot({
    path: resolve(captures, "fiche-lecture-seule.png"),
    animations: "disabled",
  });
  const definition = (await request("/inventories")).inventories.find(
    (item) => item.id === inventory,
  );
  assert.deepEqual(
    definition.attributes.map((item) => item.key),
    ["Label", "Code", "Cost", "Active"],
  );

  // The feed changes: one cost updated, the wiki disappears and is removed.
  rows = [{ ...rows[0], Cost: 350 }, rows[1]];
  panel = await openSource();
  await panel.getByRole("button", { name: "Synchroniser maintenant" }).click();
  await panel
    .getByText("0 créés · 1 mis à jour · 1 supprimés")
    .waitFor({ timeout: 15000 });
  await page.goto(origin + `/#inventory/${inventory}`);
  await page.getByText("ERP Finance").waitFor();
  await expect(page.getByText("Wiki interne")).toHaveCount(0);

  // Five more applications, then an answer that lost most of them: nothing is removed
  // until somebody confirms.
  const kept = rows;
  rows = [
    ...kept,
    ...["B1", "B2", "B3", "B4", "B5"].map((code) => ({
      Code: code,
      Label: `Service ${code}`,
      Cost: 10,
      Active: true,
    })),
  ];
  panel = await openSource();
  await panel.getByRole("button", { name: "Synchroniser maintenant" }).click();
  await panel
    .getByText("5 créés · 0 mis à jour · 0 supprimés")
    .waitFor({ timeout: 15000 });
  rows = kept;
  await panel.getByRole("button", { name: "Synchroniser maintenant" }).click();
  await panel
    .getByText("Le flux ne contient plus 5/7 des objets")
    .waitFor({ timeout: 15000 });
  const inventoryObjects = async () =>
    (await request(`/inventories/${inventory}/objects`)).total;
  assert.equal(await inventoryObjects(), 7);
  await panel
    .getByRole("button", { name: "Accepter ces suppressions…" })
    .click();
  const removal = page.getByRole("dialog", {
    name: "Supprimer les objets absents du flux ?",
  });
  await removal.getByText("Les liens ne reviennent pas").waitFor();
  await page.screenshot({
    path: resolve(captures, "suppression-a-confirmer.png"),
    animations: "disabled",
  });
  await removal
    .getByRole("button", { name: "Supprimer et synchroniser" })
    .click();
  await panel
    .getByText("0 créés · 0 mis à jour · 5 supprimés")
    .waitFor({ timeout: 15000 });
  assert.equal(await inventoryObjects(), 2);

  // The service stops: the run fails and says why.
  service.closeAllConnections();
  service.close();
  panel = await openSource();
  await panel.getByRole("button", { name: "Synchroniser maintenant" }).click();
  await panel.getByText("Service injoignable.").waitFor({ timeout: 15000 });
  await panel
    .locator(".inventory-source-runs tbody tr")
    .last()
    .evaluate((node) => node.scrollIntoView({ block: "end" }));
  await page.screenshot({
    path: resolve(captures, "erreur-service-arrete.png"),
    animations: "disabled",
  });
  assert.deepEqual(errors, []);
  console.log(
    "OData source browser passed: Basic auth refused then accepted, discovery, derived structure preview, replacement confirmation (cancel then confirm), encrypted secret kept, first run replacing attributes and items, fed badge, read-only list and item, resync update and removal, large removal held until confirmed, stopped service error.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  service.close();
  if (organization)
    for (const table of [
      "inventory_source_objects",
      "inventory_source_runs",
      "inventory_sources",
      "inventory_objects",
      "inventory_definitions",
      "audit_events",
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
