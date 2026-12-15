// Recipe: copy, paste, duplicate and cut in the editor, in one diagram and from one to
// another. The copy is saved as new elements, without the links kept by Scalengi.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
import {
  addNode,
  connectNodes,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";
const requireService = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
);
const pg = requireService("pg");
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
    email: `copy-paste-${randomUUID()}@scalengi.invalid`,
    displayName: "Recette Copie",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8198";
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
/** Writes a document through a short-lived live session, like the editor does. */
async function seed(processId, build) {
  const initial = await request(`/processes/${processId}/document`);
  const document = build(initial.document);
  const transaction = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: initial.revision,
  });
  const session = (
    await request(`/processes/${processId}/document/live/sessions`, "POST", {})
  ).sessionId;
  const live = await request(
    `/processes/${processId}/document/live/${session}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(transaction),
    },
  );
  await request(`/processes/${processId}/document/transactions`, "POST", {
    transaction,
    sessionId: session,
    locks: live.locks
      .filter((l) => l.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${processId}/document/live/${session}`, "DELETE");
  return document;
}
async function waitFor(check, what) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.fail(`Never reached: ${what}`);
}
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      metamodel: "empty",
      name: "Recette copier-coller",
    })
  ).id;
  const catalog = (await request("/catalogs", "POST", { name: "Parcours" })).id;
  const create = async (name) =>
    (await request(`/catalogs/${catalog}/processes`, "POST", { name })).id;
  const source = await create("Commande");
  const target = await create("Livraison");
  const seeded = await seed(source, (document) => {
    for (const [x, label] of [
      [0, "Réception"],
      [320, "Préparation"],
    ])
      document = addNode(
        document,
        registry,
        "core:activity",
        { x, y: 120 },
        label,
      );
    return connectNodes(document, document.nodes[0].id, document.nodes[1].id);
  });
  const reception = seeded.nodes[0].id;
  const linksPath = (id) =>
    `/processes/${source}/document/elements/${id}/links`;
  await request(linksPath(reception), "PUT", {
    revision: (await request(linksPath(reception))).revision,
    links: [
      {
        targetType: "external",
        targetId: randomUUID(),
        label: "Mode opératoire",
        url: "https://docs.example.org/mode-operatoire",
      },
    ],
  });

  await app.listen({ host: "127.0.0.1", port: 8198 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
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
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  const nodes = page.locator(".react-flow__node");
  const edit = async (id) => {
    await page.goto(`${origin}/#modeling/${id}?mode=edit`);
    await page
      .getByLabel("Collaboration", { exact: true })
      .getByText("1 participant connecté", { exact: true })
      .waitFor();
  };
  const saved = async (id, expected, what) => {
    await waitFor(async () => {
      const { document } = await request(`/processes/${id}/document`);
      return (
        document.nodes.length === expected.nodes &&
        document.edges.length === expected.edges &&
        document
      );
    }, what);
    return (await request(`/processes/${id}/document`)).document;
  };

  // 1. Both shapes and their link, pasted in the same diagram and saved.
  await edit(source);
  await nodes.filter({ hasText: "Réception" }).click();
  await nodes
    .filter({ hasText: "Préparation" })
    .click({ modifiers: ["ControlOrMeta"] });
  await page.keyboard.press("ControlOrMeta+c");
  await page.keyboard.press("ControlOrMeta+v");
  const pasted = await saved(source, { nodes: 4, edges: 2 }, "pasted shapes");
  const copy = pasted.nodes.slice(2).find((node) => node.label === "Réception");
  assert.notEqual(copy.id, reception);
  assert.equal(
    pasted.edges[1].sourceNodeId,
    copy.id,
    "the copied link joins the copies",
  );

  // 2. What Scalengi attaches to an element stays with the original.
  const linksOf = async (id) => (await request(linksPath(id))).links;
  assert.equal((await linksOf(reception)).length, 1);
  assert.equal((await linksOf(copy.id)).length, 0);

  // 3. Duplicate then cut: the server follows, one undo per step.
  await page.keyboard.press("ControlOrMeta+d");
  await saved(source, { nodes: 6, edges: 3 }, "duplicated shapes");
  await page.keyboard.press("ControlOrMeta+x");
  await saved(source, { nodes: 4, edges: 2 }, "cut shapes");
  await page.keyboard.press("ControlOrMeta+z");
  await saved(source, { nodes: 6, edges: 3 }, "undone cut");

  // 4. In another diagram, through the system clipboard.
  await edit(target);
  await page
    .locator(".react-flow__pane")
    .click({ position: { x: 500, y: 400 } });
  await page.keyboard.press("ControlOrMeta+v");
  const other = await saved(target, { nodes: 2, edges: 1 }, "other diagram");
  assert.deepEqual(other.nodes.map((node) => node.label).sort(), [
    "Préparation",
    "Réception",
  ]);

  // 5. Reading: copying is possible, nothing changes the diagram.
  await page.goto(`${origin}/#modeling/${target}`);
  await nodes.first().waitFor();
  await nodes.first().click();
  for (const key of ["c", "v", "d", "x"])
    await page.keyboard.press(`ControlOrMeta+${key}`);
  await page.waitForTimeout(500);
  assert.equal(await nodes.count(), 2, "reading never changes the diagram");
  await saved(target, { nodes: 2, edges: 1 }, "reading changes nothing");

  assert.deepEqual(errors, []);
  console.log("Copy, paste, duplicate and cut: OK");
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
