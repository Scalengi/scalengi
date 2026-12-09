// Recipe: side cards in the presentation, links to one element of a diagram,
// and the animated entry into a linked diagram (with the reduced-motion preference).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { chromium } from "@playwright/test";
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
    email: `presentation-${randomUUID()}@scalengi.invalid`,
    displayName: "Recette Présentation",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8195";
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
const shots = "reports/screenshots/presentation-links";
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
const flow = (id, sourceNodeId, targetNodeId, label = "") => ({
  id,
  sourceNodeId,
  targetNodeId,
  kind: "flow",
  label,
  properties: {},
});
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      metamodel: "empty",
      name: "Recette présentation",
    })
  ).id;
  const catalog = (
    await request("/catalogs", "POST", { name: "Parcours présentation" })
  ).id;
  const main = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traitement des commandes",
    })
  ).id;
  const sub = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Préparation en entrepôt",
      description: "Prélever, emballer et expédier chaque commande validée.",
    })
  ).id;
  const shipping = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Expédition régionale",
    })
  ).id;
  const mainDoc = await seed(main, (document) => {
    for (const [x, label] of [
      [0, "Réception"],
      [420, "Contrôle"],
      [840, "Préparation"],
    ])
      document = addNode(
        document,
        registry,
        "core:activity",
        { x, y: 120 },
        label,
      );
    const [a, b, c] = document.nodes.map((n) => n.id);
    return {
      ...document,
      nodes: document.nodes.map((n) =>
        n.id === c
          ? {
              ...n,
              properties: {
                ...n.properties,
                description:
                  "Rassembler les articles de la commande et préparer le colis.",
              },
            }
          : n,
      ),
      edges: [
        flow("e-1", a, b, "Commande reçue"),
        flow("e-2", b, c, "Conforme"),
      ],
    };
  });
  const subDoc = await seed(sub, (document) => {
    for (const [x, label] of [
      [0, "Prélèvement"],
      [420, "Emballage"],
      [840, "Expédition"],
    ])
      document = addNode(
        document,
        registry,
        "core:activity",
        { x, y: 120 },
        label,
      );
    // Enough elements for the element list to scroll.
    for (let i = 1; i <= 9; i += 1)
      document = addNode(
        document,
        registry,
        "core:activity",
        { x: (i - 1) * 220, y: 520 },
        `Contrôle qualité ${i}`,
      );
    const [a, b, c] = document.nodes.map((n) => n.id);
    return { ...document, edges: [flow("s-1", a, b), flow("s-2", b, c)] };
  });
  // A task inside a pool inherits the pool's links, like the RACI held by a lane.
  const shippingDoc = await seed(shipping, (document) => {
    document = addNode(
      document,
      registry,
      "bpmn:pool",
      { x: 0, y: 0 },
      "Quai de chargement",
    );
    return addNode(
      document,
      registry,
      "bpmn:task",
      { x: 220, y: 90 },
      "Charger le camion",
    );
  });
  const pool = shippingDoc.nodes.find((n) => n.shapeId === "bpmn:pool").id;
  const truck = shippingDoc.nodes.find((n) => n.label === "Charger le camion");
  assert.equal(truck.parentId, pool, "the task sits in the pool");
  await request(
    `/processes/${shipping}/document/elements/${pool}/links`,
    "PUT",
    { revision: 0, links: [{ targetType: "process", targetId: sub }] },
  );
  const preparation = mainDoc.nodes[2].id;
  const packing = subDoc.nodes[1].id;
  await request(
    `/processes/${main}/document/elements/${preparation}/responsibilities`,
    "PUT",
    {
      revision: 0,
      assignments: [
        { type: "executor", subjectType: "user", subjectId: actor.user.id },
      ],
    },
  );
  await app.listen({ host: "127.0.0.1", port: 8195 });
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
  await mkdir(shots, { recursive: true });
  const dark = async (on) =>
    page.evaluate((value) => {
      document.documentElement.dataset.theme = value ? "dark" : "light";
    }, on);

  // 1. Choosing the diagram saves the link at once; aiming at one element is optional.
  await page.goto(`${origin}/#modeling/${main}?mode=edit`);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await page
    .locator(".react-flow__node")
    .filter({ hasText: "Préparation" })
    .click();
  await page
    .getByRole("button", { name: "Lier un schéma", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Choisir un schéma", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Rechercher une cible", exact: true })
    .fill("Préparation en");
  await page
    .getByRole("option", { name: "Préparation en entrepôt", exact: true })
    .click();
  const whole = page.getByRole("link", {
    name: "Schéma Préparation en entrepôt",
    exact: true,
  });
  await whole.waitFor();
  const first = (
    await request(`/processes/${main}/document/elements/${preparation}/links`)
  ).links[0];
  assert.equal(first.targetId, sub);
  assert.equal(
    first.targetElementId,
    undefined,
    "no second list is needed for a whole diagram",
  );
  await whole.hover();
  await page.screenshot({
    path: `${shots}/lien-schema-survol.png`,
    animations: "disabled",
  });
  // One click on the target button opens the elements of that diagram.
  await page
    .getByRole("button", {
      name: "Cibler un élément du schéma Préparation en entrepôt",
      exact: true,
    })
    .click();
  const options = page.getByRole("listbox", {
    name: "Éléments du schéma",
    exact: true,
  });
  await options.getByRole("option", { name: /^Emballage/ }).waitFor();
  assert.equal(
    await options.getByRole("option", { name: /^Tout le schéma/ }).count(),
    0,
    '"whole diagram" only once an element is aimed at',
  );
  // Only the options scroll: rows never slide over the search bar.
  await options.evaluate((list) => {
    list.scrollTop = list.scrollHeight;
  });
  await page.waitForTimeout(150);
  const clipped = await page.evaluate(() => {
    const menu = document.querySelector(".property-choice-menu"),
      search = menu.querySelector("input"),
      list = menu.querySelector(".property-options");
    const bar = search.getBoundingClientRect(),
      box = list.getBoundingClientRect();
    return {
      menuScroll: menu.scrollHeight - menu.clientHeight,
      listTop: box.top,
      barBottom: bar.bottom,
      hidden: [...list.querySelectorAll(".responsibility-indicator")].filter(
        (icon) => {
          const r = icon.getBoundingClientRect();
          return r.bottom > bar.top && r.top < bar.bottom;
        },
      ).length,
      topAtPoint:
        document.elementFromPoint(
          bar.left + bar.width / 2,
          bar.top + bar.height / 2,
        ) === search,
    };
  });
  assert.equal(clipped.menuScroll, 0, "the menu itself never scrolls");
  assert(
    clipped.listTop >= clipped.barBottom - 1,
    "the list starts below the search bar",
  );
  assert.equal(
    clipped.topAtPoint,
    true,
    "nothing is painted over the search bar",
  );
  await options
    .getByRole("option", { name: /^Contrôle qualité/ })
    .last()
    .hover();
  await page.screenshot({
    path: `${shots}/lien-element-choix.png`,
    animations: "disabled",
  });
  await dark(true);
  await page.screenshot({
    path: `${shots}/lien-element-choix-sombre.png`,
    animations: "disabled",
  });
  await dark(false);
  await options.evaluate((list) => {
    list.scrollTop = 0;
  });
  await options.getByRole("option", { name: /^Emballage/ }).click();
  const link = page.getByRole("link", {
    name: "Élément Emballage du schéma Préparation en entrepôt",
    exact: true,
  });
  await link.waitFor();
  const saved = (
    await request(`/processes/${main}/document/elements/${preparation}/links`)
  ).links[0];
  assert.equal(saved.targetId, sub);
  assert.equal(saved.targetElementId, packing);
  assert.equal(saved.targetElementLabel, "Emballage");
  await page.screenshot({
    path: `${shots}/lien-element.png`,
    animations: "disabled",
  });
  await link.hover();
  await page.screenshot({
    path: `${shots}/lien-element-survol.png`,
    animations: "disabled",
  });
  await dark(true);
  await page.screenshot({
    path: `${shots}/lien-element-survol-sombre.png`,
    animations: "disabled",
  });
  await dark(false);

  // 2. The link opens the target diagram on that element.
  await link.click();
  await page.waitForURL(
    (url) =>
      url.hash.includes(`#modeling/${sub}`) &&
      url.hash.includes(`element=${packing}`),
  );
  await page.getByRole("heading", { name: "Emballage", exact: true }).waitFor();
  await page.goto(`${origin}/#modeling/${main}?mode=edit`);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();

  // Reads of the linked diagram's document, to check it is fetched ahead of the entry.
  const documentLoads = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path === `/api/v1/processes/${sub}/document`)
      documentLoads.push(Date.now());
  });
  // 3. Presentation side cards: record on the left, relations on the right.
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await page.getByRole("button", { name: "Présentation", exact: true }).click();
  const controls = page.getByRole("region", {
    name: "Présentation guidée",
    exact: true,
  });
  await controls.getByText("Réception", { exact: true }).waitFor();
  const relations = page.getByRole("complementary", {
    name: "Relations de Réception",
    exact: true,
  });
  await page
    .getByRole("complementary", { name: "Fiche de Réception", exact: true })
    .waitFor();
  await relations
    .getByRole("button", { name: "Aller à Contrôle", exact: true })
    .click();
  await controls.getByText("Contrôle", { exact: true }).waitFor();
  await page
    .getByRole("complementary", { name: "Relations de Contrôle", exact: true })
    .getByRole("button", { name: "Aller à Préparation", exact: true })
    .click();
  const record = page.getByRole("complementary", {
    name: "Fiche de Préparation",
    exact: true,
  });
  await record
    .getByText("Rassembler les articles de la commande et préparer le colis.", {
      exact: true,
    })
    .waitFor();
  await record.getByText("Recette Présentation").waitFor();
  const prepRelations = page.getByRole("complementary", {
    name: "Relations de Préparation",
    exact: true,
  });
  await prepRelations
    .getByRole("button", { name: "Revenir à Contrôle", exact: true })
    .waitFor();
  const enterButton = prepRelations.getByRole("button", {
    name: "Entrer dans le schéma Préparation en entrepôt",
    exact: true,
  });
  await enterButton.waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({
    path: `${shots}/presentation-cotes.png`,
    animations: "disabled",
  });
  await enterButton.hover();
  await page.screenshot({
    path: `${shots}/presentation-cotes-survol.png`,
    animations: "disabled",
  });
  await dark(true);
  await page.screenshot({
    path: `${shots}/presentation-cotes-sombre.png`,
    animations: "disabled",
  });
  await controls
    .getByRole("button", {
      name: "Afficher les relations de l’objet",
      exact: true,
    })
    .hover();
  await page.screenshot({
    path: `${shots}/presentation-bascules-sombre.png`,
    animations: "disabled",
  });
  await dark(false);

  // The toolbar hides and shows each card; the choice is kept.
  const toggleRecord = controls.getByRole("button", {
    name: "Afficher la fiche de l’objet",
    exact: true,
  });
  assert.equal(await toggleRecord.getAttribute("aria-pressed"), "true");
  await toggleRecord.click();
  await record.waitFor({ state: "detached" });
  assert.equal(await toggleRecord.getAttribute("aria-pressed"), "false");
  assert.equal(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("scalengi:presentation-asides"))
          .details,
    ),
    false,
  );
  await page.screenshot({
    path: `${shots}/presentation-fiche-masquee.png`,
    animations: "disabled",
  });
  await toggleRecord.click();
  await record.waitFor();

  // 4. "Next" on the last object of the chain enters its linked diagram, on the linked element.
  const next = controls.getByRole("button", {
    name: "Entrer dans le schéma Préparation en entrepôt",
    exact: true,
  });
  await next.waitFor();
  // Presented fullscreen: the scene change keeps fullscreen, the cover hides the switch.
  await controls
    .getByRole("button", { name: "Plein écran", exact: true })
    .click();
  await page.waitForFunction(() =>
    document.fullscreenElement?.classList.contains("modeling-route"),
  );
  await page.evaluate(() => {
    window.__sawLoading = false;
    const route = document.querySelector(".modeling-route");
    new MutationObserver(() => {
      if (route.querySelector(':scope > p.notice[role="status"]'))
        window.__sawLoading = true;
    }).observe(route, { childList: true });
  });
  const started = Date.now();
  await next.click();
  await page.locator(".modeling-scene-cover").waitFor({ state: "attached" });
  await page.waitForURL((url) => url.hash.includes(`#modeling/${sub}`));
  const entered = Date.now() - started;
  // No loading indicator is ever shown between the two diagrams.
  await page
    .locator(".modeling-scene-cover")
    .waitFor({ state: "detached", timeout: 5000 });
  assert.equal(
    await page.evaluate(() => window.__sawLoading),
    false,
    "no loading notice between the two diagrams",
  );
  assert(documentLoads.length >= 1, "the target diagram is read");
  assert(
    documentLoads.every((at) => at - started < 300),
    `the target diagram is fetched ahead or during the dive, never after it (${documentLoads.map((at) => at - started)})`,
  );
  assert.equal(
    await page.evaluate(() =>
      document.fullscreenElement?.classList.contains("modeling-route"),
    ),
    true,
    "fullscreen survives the scene change",
  );
  const subControls = page.getByRole("region", {
    name: "Présentation guidée",
    exact: true,
  });
  await subControls.getByText("Emballage", { exact: true }).waitFor();
  await page
    .getByRole("complementary", { name: "Fiche de Emballage", exact: true })
    .waitFor();
  await page.waitForFunction(() => !location.hash.includes("present=1"));
  await page.waitForTimeout(900);
  await page.screenshot({
    path: `${shots}/presentation-arrivee.png`,
    animations: "disabled",
  });
  assert(
    entered >= 400,
    `the dive is animated with full motion (${entered} ms)`,
  );
  // Parents of the focused object: the element that dived here, and the pool that
  // links the whole diagram (inherited by every element).
  const packRelations = page.getByRole("complementary", {
    name: "Relations de Emballage",
    exact: true,
  });
  await packRelations
    .getByRole("button", {
      name: "Remonter au schéma Traitement des commandes",
      exact: true,
    })
    .waitFor();
  await packRelations
    .getByRole("button", {
      name: "Remonter au schéma Expédition régionale · Hérité de Préparation en entrepôt",
      exact: true,
    })
    .waitFor();
  await page.screenshot({
    path: `${shots}/presentation-parents.png`,
    animations: "disabled",
  });
  await dark(true);
  await page.screenshot({
    path: `${shots}/presentation-parents-sombre.png`,
    animations: "disabled",
  });
  await dark(false);
  // Arrow up goes back to where we came from: the parent emerges from "Préparation".
  await page.keyboard.press("ArrowUp");
  await page.waitForURL((url) => url.hash.includes(`#modeling/${main}`));
  await controls.getByText("Préparation", { exact: true }).waitFor();
  await page
    .locator(".modeling-scene-cover")
    .waitFor({ state: "detached", timeout: 5000 });
  assert.equal(
    await page.evaluate(() =>
      document.fullscreenElement?.classList.contains("modeling-route"),
    ),
    true,
    "fullscreen kept going up",
  );
  // Arrow down enters the linked diagram again, on its element.
  await page.keyboard.press("ArrowDown");
  await page.waitForURL((url) => url.hash.includes(`#modeling/${sub}`));
  await subControls.getByText("Emballage", { exact: true }).waitFor();
  await page
    .locator(".modeling-scene-cover")
    .waitFor({ state: "detached", timeout: 5000 });
  await page.keyboard.press("Escape");
  await subControls.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.fullscreenElement === null);

  // 4a. Parents in the business links of an element, own and inherited from the diagram.
  await page.goto(`${origin}/#modeling/${sub}?mode=edit`);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await page
    .locator(".react-flow__node")
    .filter({ hasText: "Emballage" })
    .click();
  const ownParent = page.getByRole("link", {
    name: "Schéma parent Traitement des commandes, depuis Préparation",
    exact: true,
  });
  await ownParent.waitFor();
  await page
    .getByRole("link", {
      name: "Schéma parent Expédition régionale, depuis Quai de chargement · Hérité de Préparation en entrepôt",
      exact: true,
    })
    .waitFor();
  await ownParent.hover();
  await page.screenshot({
    path: `${shots}/liens-parents.png`,
    animations: "disabled",
  });
  await dark(true);
  await page.screenshot({
    path: `${shots}/liens-parents-sombre.png`,
    animations: "disabled",
  });
  await dark(false);
  assert.equal(
    await ownParent.getAttribute("href"),
    `#modeling/${main}?returnTo=%23processes&element=${preparation}&organizationId=${organization}`,
  );

  // 4b'. Whole diagram framed: its record, its parents, and keyboard choice between them.
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await page.getByRole("button", { name: "Présentation", exact: true }).click();
  await subControls.waitFor();
  await subControls
    .getByRole("button", { name: "Vue d’ensemble", exact: true })
    .click();
  const diagramRecord = page.getByRole("complementary", {
    name: "Fiche du schéma Préparation en entrepôt",
    exact: true,
  });
  await diagramRecord
    .getByText("Prélever, emballer et expédier chaque commande validée.", {
      exact: true,
    })
    .waitFor();
  const diagramRelations = page.getByRole("complementary", {
    name: "Relations du schéma Préparation en entrepôt",
    exact: true,
  });
  await diagramRelations
    .getByRole("button", {
      name: "Remonter au schéma Traitement des commandes",
      exact: true,
    })
    .waitFor();
  await diagramRelations
    .getByRole("button", {
      name: "Remonter au schéma Expédition régionale",
      exact: true,
    })
    .waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({
    path: `${shots}/presentation-vue-ensemble.png`,
    animations: "disabled",
  });
  await dark(true);
  await page.screenshot({
    path: `${shots}/presentation-vue-ensemble-sombre.png`,
    animations: "disabled",
  });
  await dark(false);
  // Two parents and no origin: arrow up opens the choice, focused for the keyboard.
  await page.keyboard.press("ArrowUp");
  const choice = subControls.getByLabel("Schémas parents", { exact: true });
  await choice.waitFor();
  assert.equal(
    await page.evaluate(
      () => document.activeElement?.closest(".presentation-branches") !== null,
    ),
    true,
    "the first parent takes the focus",
  );
  await page.screenshot({
    path: `${shots}/presentation-choix-parent.png`,
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await choice.waitFor({ state: "detached" });
  await subControls.waitFor();
  await page.keyboard.press("ArrowUp");
  await choice.waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.waitForURL(
    (url) =>
      url.hash.includes(`#modeling/${main}`) ||
      url.hash.includes(`#modeling/${shipping}`),
  );
  await page
    .locator(".modeling-scene-cover")
    .waitFor({ state: "detached", timeout: 5000 });
  await page.keyboard.press("Escape");
  await controls.waitFor({ state: "detached" });

  // 4b. Inherited links: a task inside a pool shows and enters the pool's diagram link.
  await page.goto(`${origin}/#modeling/${shipping}?mode=edit`);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await page
    .locator(".react-flow__node")
    .filter({ hasText: "Charger le camion" })
    .last()
    .click();
  const inheritedRow = page.getByRole("link", {
    name: "Schéma Préparation en entrepôt · Hérité de Quai de chargement",
    exact: true,
  });
  await inheritedRow.waitFor();
  assert.equal(
    (
      await request(
        `/processes/${shipping}/document/elements/${truck.id}/links`,
      )
    ).links.length,
    0,
    "inherited, not copied",
  );
  await inheritedRow.hover();
  await page.screenshot({
    path: `${shots}/lien-herite.png`,
    animations: "disabled",
  });
  await dark(true);
  await page.screenshot({
    path: `${shots}/lien-herite-sombre.png`,
    animations: "disabled",
  });
  await dark(false);
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await page.getByRole("button", { name: "Présentation", exact: true }).click();
  await controls.getByText("Charger le camion", { exact: true }).waitFor();
  const truckRelations = page.getByRole("complementary", {
    name: "Relations de Charger le camion",
    exact: true,
  });
  await truckRelations
    .getByRole("button", {
      name: "Entrer dans le schéma Préparation en entrepôt · Hérité de Quai de chargement",
      exact: true,
    })
    .waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({
    path: `${shots}/presentation-lien-herite.png`,
    animations: "disabled",
  });
  // The last object of its chain enters the inherited diagram with "Next".
  await controls
    .getByRole("button", {
      name: "Entrer dans le schéma Préparation en entrepôt",
      exact: true,
    })
    .click();
  await page.waitForURL((url) => url.hash.includes(`#modeling/${sub}`));
  // A link to the whole diagram arrives on the overview, never on a step.
  await subControls.getByText("Vue d’ensemble", { exact: true }).waitFor();
  await page
    .getByRole("complementary", {
      name: "Fiche du schéma Préparation en entrepôt",
      exact: true,
    })
    .waitFor();
  await page
    .locator(".modeling-scene-cover")
    .waitFor({ state: "detached", timeout: 5000 });
  await page.waitForTimeout(1000);
  const framed = await page.evaluate(() => {
    const pane = document.querySelector(".react-flow").getBoundingClientRect();
    return [...document.querySelectorAll(".react-flow__node")].every((node) => {
      const box = node.getBoundingClientRect();
      return (
        box.left >= pane.left - 1 &&
        box.right <= pane.right + 1 &&
        box.top >= pane.top - 1 &&
        box.bottom <= pane.bottom + 1
      );
    });
  });
  assert.equal(framed, true, "the whole diagram is framed on arrival");
  assert.equal(
    await page.locator(".react-flow__node.selected").count(),
    0,
    "no element is selected on a whole-diagram arrival",
  );
  await page.screenshot({
    path: `${shots}/presentation-arrivee-schema-entier.png`,
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await subControls.waitFor({ state: "detached" });

  // 5. Reduced motion: the same entry is immediate.
  await request("/preferences", "PUT", { motion: "reduced" });
  await page.goto(`${origin}/#modeling/${main}?mode=edit`);
  await page.reload();
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText(/^\d+ participants? connectés?$/)
    .waitFor();
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.motion),
    "reduced",
  );
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await page
    .locator(".react-flow__node")
    .filter({ hasText: "Préparation" })
    .click();
  await page.getByRole("button", { name: "Présentation", exact: true }).click();
  await controls.getByText("Préparation", { exact: true }).waitFor();
  const quick = Date.now();
  await controls
    .getByRole("button", {
      name: "Entrer dans le schéma Préparation en entrepôt",
      exact: true,
    })
    .click();
  await page.waitForURL((url) => url.hash.includes(`#modeling/${sub}`));
  assert(
    Date.now() - quick < 400,
    `reduced motion enters at once (${Date.now() - quick} ms)`,
  );
  await subControls.getByText("Emballage", { exact: true }).waitFor();
  await request("/preferences", "PUT", { motion: "full" });

  // 6. Narrow screens fold the side cards away and keep the controls usable.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  assert.equal(await page.locator(".presentation-aside").count(), 0);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.screenshot({
    path: `${shots}/presentation-mobile.png`,
    animations: "disabled",
  });
  assert.equal(
    (await request(`/processes/${main}/document`)).revision,
    1,
    "Presentation never modifies the document",
  );
  assert.deepEqual(errors, [], "Browser JS/CSP errors");
  console.log(
    "Presentation passed: diagram link saved at once with optional element aim, element list scrolling under its search bar, element navigation, inherited links from a pool in the inspector and the presentation, parent diagrams in the business links and the presentation (own and inherited from the diagram), arrow up back to the origin (rise/emerge) and arrow down into the linked diagram, whole-diagram record with parents and keyboard choice between parents, side record and relations with toggles kept, seamless prefetched entry (cover, no loading notice, fullscreen kept) on the linked element, whole-diagram links arriving on the framed overview, reduced-motion instant entry, folded cards on mobile, light/dark rest and hover screenshots.",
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
