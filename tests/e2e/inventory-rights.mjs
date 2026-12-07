import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
import {
  addNode,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";
// An edit share lets a
// contributor write a restricted inventory; shares of an open inventory say they are
// inactive; a type change that would lose values names the objects; a source runs every
// N minutes, hours or days; a canvas badge opens the linked object beside the diagram.
// Run: python3 scripts/test-workspace.py --inventory-rights-browser
const database = createDatabase(process.env.TEST_DATABASE_URL);
const registry = createRegistryFromLibraries(bundledLibraries);
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `invr-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  marc = session("Marc Contributeur"),
  paul = session("Paul Lecteur");
const people = [owner, marc, paul];
// A fake OData service without authentication, enough to read its entity sets.
const metadata = `<?xml version="1.0" encoding="utf-8"?><edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices><Schema Namespace="Demo" xmlns="http://docs.oasis-open.org/odata/ns/edm"><EntityType Name="Server"><Key><PropertyRef Name="Code"/></Key><Property Name="Code" Type="Edm.String" Nullable="false"/><Property Name="Label" Type="Edm.String"/></EntityType><EntityContainer Name="Container"><EntitySet Name="Servers" EntityType="Demo.Server"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`;
const service = createServer((request, response) => {
  const target = new URL(request.url, "http://127.0.0.1");
  if (target.pathname === "/odata/$metadata") {
    response.setHeader("content-type", "application/xml");
    response.end(metadata);
    return;
  }
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ value: [{ Code: "S1", Label: "Serveur 1" }] }));
});
service.listen(0, "127.0.0.1");
await once(service, "listening");
const serviceUrl = `http://127.0.0.1:${service.address().port}/odata/`;
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8345);
const origin = `http://127.0.0.1:${port}`;
const app = await createApp(
  {
    WEB_ROOT: resolve(process.env.SCALENGI_BROWSER_WEB_ROOT ?? "apps/web/dist"),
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
        const found = people.find(
          (p) => cookie === `scalengi_session=${p.user.id}`,
        );
        if (!found) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return found;
      },
    },
  },
);
let organization, browser;
async function request(path, method = "GET", payload, as = owner) {
  const response = await app.inject({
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
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
/** Writes a document through a short-lived live session, like the editor does. */
async function seed(processId, build) {
  const initial = await request(`/processes/${processId}/document`);
  const document = build(initial.document);
  const transaction = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: initial.revision,
  });
  const live = (
    await request(`/processes/${processId}/document/live/sessions`, "POST", {})
  ).sessionId;
  const state = await request(
    `/processes/${processId}/document/live/${live}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(transaction),
    },
  );
  await request(`/processes/${processId}/document/transactions`, "POST", {
    transaction,
    sessionId: live,
    locks: state.locks
      .filter((l) => l.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${processId}/document/live/${live}`, "DELETE");
  return document;
}
const attribute = (key, label, type, required = false) => ({
  id: randomUUID(),
  key,
  label,
  type,
  required,
});
const captures = resolve("reports/screenshots/inventory-rights");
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
      name: "Inventory rights",
      metamodel: "empty",
    })
  ).id;
  const { roles } = await request("/access-roles");
  const viewer = roles.find((r) => r.systemKey === "viewer").id;
  const contributing = (
    await request("/access-roles", "POST", {
      name: "Contribution",
      permissions: [
        "process.read",
        "process.edit",
        "inventory.read",
        "inventory.browse",
      ],
    })
  ).id;
  // A role without inventory reading, for the dependency check below.
  await request("/access-roles", "POST", {
    name: "Outils",
    permissions: ["process.read"],
  });
  for (const [person, accessRoleId] of [
    [marc, contributing],
    [paul, viewer],
  ])
    await request("/members", "POST", {
      email: person.user.email,
      role: "member",
      accessRoleId,
    });
  const apps = randomUUID(),
    servers = randomUUID();
  const code = attribute("code", "Code", "text");
  const appsDefinition = {
    id: apps,
    name: "Applications",
    description: "",
    icon: "boxes",
    color: "#2563eb",
    attributes: [attribute("title", "Nom", "text", true), code],
  };
  await request(`/inventories/${apps}`, "PUT", {
    definition: appsDefinition,
    expectedVersion: null,
  });
  await request(`/inventories/${servers}`, "PUT", {
    definition: {
      id: servers,
      name: "Serveurs",
      description: "",
      icon: "server",
      color: "#0f766e",
      attributes: [attribute("title", "Nom", "text", true)],
    },
    expectedVersion: null,
  });
  const objects = {};
  for (const [title, value] of [
    ["CRM", "12"],
    ["ERP", "ERP-FIN"],
    ["Wiki", "W-3"],
  ]) {
    const id = randomUUID();
    await request(`/inventories/${apps}/objects/${id}`, "PUT", {
      values: { title, code: value },
      expectedVersion: null,
    });
    objects[title] = id;
  }
  // Applications is restricted and shared for editing with Marc and Paul; Serveurs
  // stays open with a share that has no effect.
  await request(`/inventories/${apps}/access`, "PUT", { restricted: true });
  for (const person of [marc, paul])
    await request(`/inventories/${apps}/permissions`, "POST", {
      userId: person.user.id,
      roleId: null,
      permission: "edit",
    });
  await request(`/inventories/${servers}/permissions`, "POST", {
    userId: paul.user.id,
    roleId: null,
    permission: "view",
  });
  // A diagram whose activity is linked to the CRM.
  const catalog = (await request("/catalogs", "POST", { name: "Processus" }))
    .id;
  const diagram = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traiter une commande",
    })
  ).id;
  const document = await seed(diagram, (initial) =>
    addNode(
      initial,
      registry,
      "core:activity",
      { x: 200, y: 160 },
      "Saisir la commande",
    ),
  );
  const activity = document.nodes[0].id;
  await request(
    `/processes/${diagram}/document/elements/${activity}/links`,
    "PUT",
    {
      revision: 0,
      links: [{ targetType: "inventory", targetId: objects.CRM }],
    },
  );

  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (as) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "fr-FR",
    });
    await context.addCookies([
      {
        name: "scalengi_session",
        value: as.user.id,
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const opened = await context.newPage();
    opened.on("pageerror", (error) => errors.push(error.message));
    return opened;
  };

  // 1. Marc edits processes and holds an edit share: he writes the object.
  const contributor = await open(marc);
  await contributor.goto(`${origin}/#inventory/${apps}/${objects.CRM}`);
  const sheet = contributor.locator(".object-form");
  await expect(sheet.getByRole("textbox", { name: "Nom" })).toHaveValue("CRM");
  await sheet.getByRole("textbox", { name: "Code" }).fill("15");
  await sheet
    .locator(".object-save-bar")
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await request(`/inventories/${apps}/objects/${objects.CRM}`)).values
          .code,
    )
    .toBe("15");
  // A save closes the object; it opens again on its address.
  await expect(sheet).toHaveCount(0);
  await contributor.goto(`${origin}/#inventory/${apps}/${objects.CRM}`);
  await expect(
    contributor.locator(".object-form").getByRole("textbox", { name: "Code" }),
  ).toHaveValue("15");
  await shot(contributor, "01-partage-modification");
  // Paul reads only: the Lecteur role caps his share.
  const reader = await open(paul);
  await reader.goto(`${origin}/#inventory/${apps}/${objects.CRM}`);
  await expect(reader.locator(".object-form").getByText("15")).toBeVisible();
  await expect(reader.locator(".object-form").getByRole("textbox")).toHaveCount(
    0,
  );
  await shot(reader, "02-lecteur-plafonne");

  // 2. the shares of an open inventory say they have no effect.
  const page = await open(owner);
  await page.goto(`${origin}/#settings/metamodel?typeId=${servers}`);
  await page.getByRole("button", { name: /^Accès/ }).click();
  const access = page.getByRole("region", { name: "Accès à Serveurs" });
  await expect(
    access.getByText("Ces partages sont inactifs", { exact: false }),
  ).toBeVisible();
  await expect(access.locator(".modeling-grants.inactive")).toHaveCount(1);
  await shot(page, "03-partages-inactifs");

  // 3. Code becomes a number; ERP and Wiki would lose their values.
  await page.goto(`${origin}/#settings/metamodel?typeId=${apps}`);
  await page.getByRole("button", { name: "Modifier le type" }).click();
  const form = page.locator(".metamodel-form-panel");
  await form
    .getByRole("combobox", { name: "Type de l’attribut 2" })
    .selectOption({ label: "Nombre" });
  await form.getByRole("button", { name: "Enregistrer", exact: true }).click();
  const blockers = form.locator(".conversion-blockers");
  await expect(blockers).toContainText("Code");
  await expect(blockers).toContainText("ERP");
  await expect(blockers).toContainText("Wiki");
  await expect(blockers).not.toContainText("CRM");
  await blockers.scrollIntoViewIfNeeded();
  await shot(page, "04-conversion-refusee");

  // 4. the source runs every N minutes (15 at least), hours or days.
  const sourcePage = await open(owner);
  await sourcePage.goto(`${origin}/#settings/metamodel?typeId=${servers}`);
  await sourcePage.getByRole("button", { name: /^Source OData/ }).click();
  const source = sourcePage.getByRole("region", {
    name: "Source OData de Serveurs",
  });
  await source.getByLabel("URL du service", { exact: true }).fill(serviceUrl);
  await source
    .getByRole("combobox", { name: /^Authentification/ })
    .selectOption("none");
  await source.getByRole("button", { name: "Lire le service" }).click();
  const schedule = source.getByRole("combobox", { name: /^Planification/ });
  await schedule.selectOption({ label: "En minutes" });
  const every = source.locator("input[name=scheduleEvery]");
  await expect(every).toHaveAttribute("min", "15");
  await every.fill("30");
  await expect(source.getByText("Au moins 15 minutes.")).toBeVisible();
  await source.locator(".inventory-source-schedule").scrollIntoViewIfNeeded();
  await shot(sourcePage, "05-frequence-source");

  // 5. the inventory badge opens the CRM beside the diagram.
  const modeling = await open(owner);
  await modeling.goto(
    `${origin}/#modeling/${diagram}?mode=edit&organizationId=${organization}`,
  );
  await modeling
    .getByRole("button", { name: "Afficher les badges métier", exact: true })
    .first()
    .click();
  await modeling.locator(".canvas-business-badge.badge-inventory").click();
  const object = modeling.locator(".inventory-object-properties");
  await expect(object).toContainText("CRM");
  await expect(
    object.getByRole("link", { name: "Ouvrir dans l’inventaire" }),
  ).toHaveAttribute("href", `#inventory/${apps}/${objects.CRM}`);
  await shot(modeling, "06-badge-objet-lie");
  // 6. managing the OData feeds ticks the inventory reading it needs.
  const rolesPage = await open(owner);
  await rolesPage.goto(`${origin}/#admin/access-roles`);
  await rolesPage
    .getByText("Outils", { exact: true })
    .locator("visible=true")
    .first()
    .click();
  await rolesPage
    .getByRole("button", {
      name: "Administration : afficher ou masquer les droits",
    })
    .click();
  await rolesPage
    .getByRole("button", {
      name: "Référentiel : afficher ou masquer les droits",
    })
    .click();
  const browse = rolesPage.getByLabel("Ouvrir les inventaires · Outils");
  await rolesPage
    .getByLabel("Configurer les sources OData des inventaires · Outils")
    .check();
  await expect(browse).toBeChecked();
  await expect(
    rolesPage.getByLabel("Voir les objets liés · Outils"),
  ).toBeChecked();
  await browse.scrollIntoViewIfNeeded();
  await shot(rolesPage, "07-dependances-cochees");
  assert.deepEqual(errors, []);
  console.log("Inventory rights browser check passed.");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  service.close();
}
