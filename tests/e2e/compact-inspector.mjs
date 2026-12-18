import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
import {
  addNode,
  addPartition,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";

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
const users = ["Alice BPMN", "Bob BPMN"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `bpmn51-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const origin = "http://127.0.0.1:8257";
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
        const session = users.find(
          (item) => cookie === `scalengi_session=${item.user.id}`,
        );
        if (!session) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return session;
      },
    },
  },
);
const captures = resolve(
  process.env.SCALENGI_INSPECTOR_CAPTURES ??
    "reports/screenshots/compact-inspector-1",
);
let organization, browser;
async function request(path, method = "GET", payload, user = users[0]) {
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
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Atelier BPMN",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
  });
  const catalog = (
    await request("/catalogs", "POST", { name: "BPMN", libraryKeys: ["bpmn"] })
  ).id;
  const process = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Lanes et aide BPMN",
    })
  ).id;
  const target = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Vue cible compacte",
    })
  ).id;
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: users[1].user.id,
    permission: "view",
  });
  const initial = await request(`/processes/${process}/document`);
  const registry = createRegistryFromLibraries(bundledLibraries);
  let document = addNode(
    initial.document,
    registry,
    "bpmn:pool",
    { x: 80, y: 80 },
    "Processus",
  );
  const poolId = document.nodes[0].id;
  document = addPartition(
    addPartition(document, registry, poolId),
    registry,
    poolId,
  );
  const lanes = document.nodes
    .filter((node) => node.shapeId === "bpmn:lane")
    .sort((a, b) => a.position.y - b.position.y);
  document = addNode(
    document,
    registry,
    "bpmn:end-event",
    { x: 220, y: 130 },
    "Fin",
  );
  const end = document.nodes.at(-1).id;
  document = addNode(
    document,
    registry,
    "bpmn:task",
    { x: 370, y: 130 },
    "Activité",
  );
  const task = document.nodes.at(-1).id;
  document = {
    ...document,
    nodes: document.nodes.map((node) =>
      [end, task].includes(node.id) ? { ...node, parentId: lanes[0].id } : node,
    ),
  };
  const tx = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: 0,
  });
  const sessionId = (
    await request(`/processes/${process}/document/live/sessions`, "POST", {})
  ).sessionId;
  const held = await request(
    `/processes/${process}/document/live/${sessionId}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(tx),
    },
  );
  await request(`/processes/${process}/document/transactions`, "POST", {
    transaction: tx,
    sessionId,
    locks: held.locks
      .filter((lock) => lock.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${process}/document/live/${sessionId}`, "DELETE");
  await app.listen({ host: "127.0.0.1", port: 8257 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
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
  const errors = [],
    failedLive = [],
    previews = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", async (response) => {
    if (response.status() >= 400 && response.url().includes("/api/v1/")) {
      console.log(
        "Refused test request",
        response.status(),
        new URL(response.url()).pathname,
        await response.text(),
      );
      if (response.url().includes("/live/")) failedLive.push(response.status());
    }
  });
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/live/")) {
      const data = request.postDataJSON();
      if (data?.interaction?.nodes?.length) previews.push(data);
    }
  });
  await mkdir(captures, { recursive: true });
  await page.goto(origin + `/#modeling/${process}?mode=edit`);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  const pane = page.locator("[data-diagram-inspector]");
  const taskNode = page.locator(`.react-flow__node[data-id="${task}"]`);
  await taskNode.click();
  await expect(pane).toBeVisible();
  await expect(
    pane.getByRole("button", { name: "Tableau RACI", exact: true }),
  ).toHaveCount(0);
  await expect(
    pane.getByRole("button", { name: "Feedbacks de l’élément", exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .getByRole("toolbar", { name: "Outils de l’éditeur" })
      .getByRole("button", { name: "Tableau RACI", exact: true }),
  ).toHaveCount(1);
  // Comments belong to reading: no comment tool while editing.
  await expect(
    page.getByRole("button", { name: "Commenter", exact: true }),
  ).toHaveCount(0);
  await pane.getByRole("tab", { name: "Style", exact: true }).click();
  const fill = pane.getByLabel("Remplissage", { exact: true });
  assert.equal((await fill.boundingBox()).width, 28);
  await fill.fill("#abcdef");
  await expect
    .poll(
      async () =>
        (await request(`/processes/${process}/document`)).document.nodes.find(
          (node) => node.id === task,
        ).style?.fill,
    )
    .toBe("#abcdef");
  await page.screenshot({
    path: resolve(captures, "styles-compacts.png"),
    animations: "disabled",
  });
  await pane.getByRole("tab", { name: "Propriétés", exact: true }).click();
  // Diagrams and inventory objects have their own section; a first
  // button chooses the catalog, as the role does for a responsibility.
  const links68 = pane.locator(".element-links");
  await expect(
    links68.getByRole("heading", { name: "Schémas liés", exact: true }),
  ).toBeVisible();
  await pane
    .getByRole("button", { name: "Lier un schéma", exact: true })
    .click();
  const scopeTrigger = links68.getByRole("button", {
    name: "Catalogue : Tous les catalogues",
    exact: true,
  });
  await expect(scopeTrigger).toBeVisible();
  await scopeTrigger.click();
  const scopes = page.getByLabel("Catalogues accessibles", { exact: true });
  await expect(
    scopes.getByRole("menuitemradio", {
      name: "Tous les catalogues",
      exact: true,
    }),
  ).toBeVisible();
  await mkdir(resolve("reports/screenshots/compact-inspector-2"), {
    recursive: true,
  });
  await page.screenshot({
    path: resolve(
      "reports/screenshots/compact-inspector-2",
      "liens-catalogues.png",
    ),
    animations: "disabled",
  });
  await scopes
    .getByRole("menuitemradio", { name: "Tous les catalogues", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Catalogues", exact: true }),
  ).toHaveCount(0);
  await pane
    .getByRole("combobox", { name: "Choisir un schéma", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Rechercher une cible", exact: true })
    .fill("Vue cible");
  await page
    .getByRole("option", { name: "Vue cible compacte", exact: true })
    .click();
  await expect(
    pane.getByRole("link", { name: "Schéma Vue cible compacte", exact: true }),
  ).toBeVisible();
  assert.equal(
    (await request(`/processes/${process}/document/elements/${task}/links`))
      .links[0].targetId,
    target,
  );
  assert(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.screenshot({
    path: resolve(captures, "liens-metier-compacts.png"),
    animations: "disabled",
  });
  await mkdir(resolve("reports/screenshots/compact-inspector-3"), {
    recursive: true,
  });
  await links68.screenshot({
    path: resolve(
      "reports/screenshots/compact-inspector-3",
      "liens-metier.png",
    ),
    animations: "disabled",
  });
  await links68
    .getByRole("link", { name: "Schéma Vue cible compacte", exact: true })
    .hover();
  await links68.screenshot({
    path: resolve(
      "reports/screenshots/compact-inspector-3",
      "liens-metier-survol.png",
    ),
    animations: "disabled",
  });
  await page.reload();
  await taskNode.click();
  await expect(
    pane.getByRole("link", { name: "Schéma Vue cible compacte", exact: true }),
  ).toBeVisible();
  await pane
    .getByRole("button", {
      name: "Retirer le lien vers Vue cible compacte",
      exact: true,
    })
    .click();
  await expect
    .poll(
      async () =>
        (await request(`/processes/${process}/document/elements/${task}/links`))
          .links.length,
    )
    .toBe(0);
  await page
    .locator(`.react-flow__node[data-id="${poolId}"]`)
    .getByText("Processus", { exact: true })
    .click();
  // The lanes are a closed section of the pool's properties.
  await pane.locator("summary", { hasText: /^Couloirs/ }).click();
  await pane.locator(".sd-lane-expand").first().click();
  await expect(
    pane.getByRole("button", { name: "Tableau RACI", exact: true }),
  ).toHaveCount(0);
  await expect(
    pane.getByRole("button", { name: "Feedbacks de l’élément", exact: true }),
  ).toHaveCount(0);
  // The editor may pan to keep the selection beside the panel: wait for the
  // camera to settle, then compare zoom only (a pan is allowed, a zoom is not).
  const settledZoom = async () => {
    const read = () =>
      page.evaluate(
        () =>
          // The working canvas, not the comparison drawn over it.
          [
            ...document.querySelectorAll(
              ".modeling-canvas .react-flow__viewport",
            ),
          ]
            .find((el) => !el.closest(".compare-canvas"))
            ?.getAttribute("style") ?? "",
      );
    let previous = "";
    await expect
      .poll(
        async () => {
          const current = await read();
          const settled = current === previous;
          previous = current;
          return settled;
        },
        { intervals: [300] },
      )
      .toBe(true);
    return /scale\(([^)]+)\)/.exec(previous)?.[1];
  };
  // Versions belong to reading: the button sits in the reading bar.
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  // Reading opens no panel until one is asked for; the canvas stays mounted.
  const zoom57 = await settledZoom();
  await page.evaluate(() => {
    window.__canvas57 = document.querySelector(".modeling-canvas .react-flow");
  });
  const versions = page.getByRole("button", {
    name: "Historique des versions",
    exact: true,
  });
  await versions.click();
  await expect(pane).toHaveAttribute("aria-label", "Versions du schéma");
  await expect(pane).toHaveCount(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert(
    await page.evaluate(
      () =>
        document.querySelector(".modeling-canvas .react-flow") ===
        window.__canvas57,
    ),
  );
  await pane.getByRole("button", { name: "Publier", exact: true }).click();
  // Opening a version splits the canvas; the panel lists the changes.
  await pane.getByRole("gridcell", { name: "n°1", exact: true }).click();
  await expect(pane).toHaveAttribute("aria-label", "Changements");
  const sides = page.locator(".compare-side");
  await expect(sides).toHaveCount(2);
  for (const side of [0, 1]) {
    await expect(sides.nth(side).locator(".react-flow__node")).toHaveCount(
      document.nodes.length,
    );
    await expect(sides.nth(side).locator(".react-flow__minimap")).toHaveCount(
      0,
    );
  }
  assert.equal(await settledZoom(), zoom57);
  assert(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.screenshot({
    path: resolve(captures, "versions-panneau.png"),
    animations: "disabled",
  });
  // Closing the comparison returns to the Versions panel.
  await pane
    .getByRole("button", { name: "Fermer la comparaison", exact: true })
    .click();
  await expect(sides).toHaveCount(0);
  await expect(pane).toHaveAttribute("aria-label", "Versions du schéma");
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(versions).toBeFocused();
  await page.getByRole("button", { name: "Mode édition", exact: true }).click();
  await taskNode.click();
  await pane
    .getByRole("textbox", { name: "Libellé", exact: true })
    .fill("Après capture");
  await expect
    .poll(
      async () =>
        (await request(`/processes/${process}/document`)).document.nodes.find(
          (node) => node.id === task,
        ).label,
    )
    .toBe("Après capture");
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await versions.click();
  // A version opens its comparison; restoring is offered there, with a reason.
  await pane.getByRole("gridcell", { name: "n°1", exact: true }).click();
  await page
    .getByRole("button", { name: "Restaurer cette version", exact: true })
    .click();
  const restore = page.getByRole("dialog", {
    name: "Restaurer la version 1",
  });
  await restore
    .getByLabel("Motif de la restauration", { exact: true })
    .fill("Recette inspecteur compact");
  await restore
    .getByRole("button", { name: "Confirmer la restauration", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await request(`/processes/${process}/document`)).document.nodes.find(
          (node) => node.id === task,
        ).label,
    )
    .toBe("Activité");
  // Restoring the version in force drops the draft: nothing new is published and the
  // internal backup is not listed.
  const history = await request(`/processes/${process}/history`);
  assert.equal(history.total, 1);
  assert.equal((await request(`/processes/${process}/draft`)).changed, false);
  const readContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  await readContext.addCookies([
    { name: "scalengi_session", value: users[1].user.id, url: origin },
  ]);
  const reader = await readContext.newPage();
  await reader.goto(origin + `/#modeling/${process}?mode=edit`);
  // A reader reads the version in force, never the draft or the versions panel.
  await reader.locator(".react-flow__node").first().waitFor();
  await expect(reader.getByRole("alert")).toHaveCount(0);
  await expect(
    reader.getByRole("button", {
      name: "Historique des versions",
      exact: true,
    }),
  ).toHaveCount(0);
  await readContext.close();
  await versions.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(pane).toHaveAttribute("aria-label", "Versions du schéma");
  assert(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.screenshot({
    path: resolve(captures, "versions-mobile.png"),
    animations: "disabled",
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(failedLive, []);
  console.log(
    "Compact inspector passed: compact styles, no duplicate RACI/comment buttons including lanes, linked-view search/save/reload/remove, one stable versions inspector, split comparison, restore with backup, draft closed to readers, mobile and reduced OS motion.",
  );
} finally {
  await browser?.close();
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
      "modeling_sessions",
      "processes",
      "catalog_permissions",
      "categories",
      "catalogs",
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
