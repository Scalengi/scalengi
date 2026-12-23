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
  bundledLibraries,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
} from "../../services/core-api/tests/support/presentation.ts";
// Installation authentication and account linking use the real identity service in
// identity-sso.mjs (scripts/test-sso.py), including this pseudo-language.
// ADR 0033: the interface walked in the pseudo-language. Every catalog text is
// shown as ⟦àççéñtéd⟧; a plain text that is not data of the recipe is a text written
// outside the catalogs, and fails the recipe. The Modeling canvas (its own package) is skipped;
// the verbatim cloud and the metamodel map, mounted the same way but owned by Scalengi, are checked.
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = ["Administratrice pseudo", "Membre pseudo"].map(
  (displayName) => ({
    user: {
      id: randomUUID(),
      email: `pseudo-${randomUUID()}@scalengi.invalid`,
      displayName,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }),
);
const [owner, member] = users;
const origin = "http://127.0.0.1:8212";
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
        const user = users.find(
          (user) => cookie === `scalengi_session=${user.user.id}`,
        );
        if (!user) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return user;
      },
    },
  },
);
let organization, browser;
async function request(path, method = "GET", payload, user = owner) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const captures = resolve("reports/screenshots/pseudo-locale");
// Data written by this recipe, shown as is in every language.
const data = [
  // Seeded step labels, and the shape title owned by the Modeling package.
  "Étape pseudo A",
  "Étape pseudo B",
  "Tâche",
  // The package has no pseudo locale: its shape titles fall back to English.
  "Task",
  "Organisation pseudo",
  // A catalogue entry without a diagram.
  "Entrée pseudo",
  "Catalogue pseudo",
  // A sub-diagram and the rows pasted into the hierarchy import.
  "Sous-processus pseudo",
  "Catégorie pseudo",
  "Niveau 1 pseudo",
  "Niveau 2 pseudo",
  "Macro pseudo",
  "Vendre pseudo",
  "Livrer pseudo",
  "Processus pseudo",
  "Applications",
  "Titre",
  "Coût",
  "Critique",
  "Application 1",
  "Application 2",
  "Fonction pseudo",
  "Couche pseudo",
  ...users.flatMap((u) => [u.user.displayName, u.user.email]),
];
// Language names are always written in their own language; dates and relative times are Intl output.
const allowed = [
  ...data,
  ...users.map((u) =>
    u.user.displayName
      .split(" ")
      .map((w) => w[0])
      .join(""),
  ),
  "Scalengi",
  "Français",
  "English",
  "Español",
  "Deutsch",
  "BPMN",
];
const intl =
  /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b|\b(?:AM|PM|ago|now|yesterday|today|tomorrow|seconds?|minutes?|hours?|days?|in)\b/g;
function leftovers(entries) {
  const found = [];
  for (const entry of entries) {
    // Catalog texts can hold other catalog texts (⟦⟦List⟧ icon⟧): remove from the innermost out.
    let rest = entry.text,
      previous;
    do {
      previous = rest;
      rest = rest.replace(/⟦[^⟦⟧]*⟧/g, " ");
    } while (rest !== previous);
    for (const value of allowed) rest = rest.split(value).join(" ");
    rest = rest.replace(intl, " ");
    if (/\p{L}{2,}/u.test(rest)) found.push(entry);
  }
  return found;
}
/** Every text node and read-out attribute of the page, outside the Modeling canvas. */
const scan = (page) =>
  page.evaluate(() => {
    const out = [];
    const outside = (el) =>
      !el.closest("script,style,noscript,template") &&
      (!el.closest("[data-scalengi-package]") ||
        !!el.closest(".scalengi-views-surface"));
    const where = (el) => {
      const parts = [];
      for (
        let node = el;
        node && node !== document.body && parts.length < 4;
        node = node.parentElement
      )
        parts.unshift(
          node.tagName.toLowerCase() +
            (node.id ? "#" + node.id : "") +
            (typeof node.className === "string" && node.className
              ? "." + node.className.trim().split(/\s+/)[0]
              : ""),
        );
      return parts.join(">");
    };
    // One sentence of the grid, cut in pieces around its numbers: read as a whole.
    const split = ".ag-paging-row-summary-content, .ag-paging-description";
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    while (walker.nextNode()) {
      const node = walker.currentNode,
        el = node.parentElement;
      if (el && outside(el) && node.nodeValue.trim() && !el.closest(split))
        out.push({ text: node.nodeValue.trim(), where: where(el) });
    }
    for (const el of document.querySelectorAll(split))
      out.push({ text: el.textContent.trim(), where: where(el) });
    for (const el of document.querySelectorAll(
      "[aria-label],[title],[placeholder],[alt],[aria-description]",
    ))
      if (outside(el))
        for (const attr of [
          "aria-label",
          "title",
          "placeholder",
          "alt",
          "aria-description",
        ]) {
          const value = el.getAttribute(attr);
          if (value && value.trim())
            out.push({ text: value.trim(), where: `${where(el)}@${attr}` });
        }
    return out;
  });
const problems = [];
let screens = 0;
// The detector itself: a plain text fails, catalog texts, data, dates and symbols pass.
assert.deepEqual(
  leftovers([
    { text: "Enregistrer" },
    { text: "⟦Sáávé⟧ Enregistrer" },
    { text: "⟦⟦Líst⟧ íçóñ⟧" },
    { text: "Applications · 12" },
    { text: "Nov 18, 2026" },
    { text: "— 3 %" },
  ]).map((e) => e.text),
  ["Enregistrer", "⟦Sáávé⟧ Enregistrer"],
);
async function check(page, name, { capture = false, recorded } = {}) {
  await page.waitForTimeout(250);
  // `recorded`: where the screen shows values as they were recorded (codes, identifiers).
  const entries = (await scan(page)).filter(
    (entry) => !recorded || !entry.where.includes(recorded),
  );
  assert.ok(entries.length > 10, `${name}: page vide`);
  for (const entry of leftovers(entries))
    problems.push(`${name} · ${entry.where} · « ${entry.text.slice(0, 80)} »`);
  if (capture)
    await page.screenshot({
      path: resolve(captures, `${name}.png`),
      animations: "disabled",
    });
  screens += 1;
}
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Organisation pseudo",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: member.user.email,
    role: "member",
    roleIds: [],
  });
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Catalogue pseudo",
      libraryKeys: ["bpmn"],
    })
  ).id;
  const process = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Processus pseudo",
    })
  ).id;
  // A sub-diagram, so the catalog page shows "Open down to".
  await request(`/catalogs/${catalog}/processes`, "POST", {
    name: "Sous-processus pseudo",
    parentId: process,
  });
  // A catalogue entry without a diagram, read on its record.
  const entry = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Entrée pseudo",
      diagram: false,
    })
  ).id;
  // Two connected steps so the guided presentation and its side cards can be walked.
  {
    const registry = createRegistryFromLibraries(bundledLibraries);
    const initial = await request(`/processes/${process}/document`);
    let document = initial.document;
    for (const [x, label] of [
      [0, "Étape pseudo A"],
      [420, "Étape pseudo B"],
    ])
      document = addNode(document, registry, "bpmn:task", { x, y: 0 }, label);
    const [a, b] = document.nodes.map((node) => node.id);
    document = {
      ...document,
      edges: [
        {
          id: "pseudo-e",
          sourceNodeId: a,
          targetNodeId: b,
          kind: "flow",
          label: "",
          properties: {},
        },
      ],
    };
    const transaction = createTransaction(initial.document, document, {
      id: randomUUID(),
      baseRevision: initial.revision,
    });
    const session = (
      await request(`/processes/${process}/document/live/sessions`, "POST", {})
    ).sessionId;
    const live = await request(
      `/processes/${process}/document/live/${session}`,
      "POST",
      {
        sequence: 1,
        presence: { selectedElementIds: [] },
        lockIds: transactionElementIds(transaction),
      },
    );
    await request(`/processes/${process}/document/transactions`, "POST", {
      transaction,
      sessionId: session,
      locks: live.locks
        .filter((lock) => lock.token)
        .map(({ elementId, token }) => ({ elementId, token })),
    });
    await request(`/processes/${process}/document/live/${session}`, "DELETE");
  }
  const apps = randomUUID();
  const attr = (key, label, type) => ({
    id: randomUUID(),
    key,
    label,
    type,
    required: key === "title",
  });
  await request(`/inventories/${apps}`, "PUT", {
    definition: {
      id: apps,
      name: "Applications",
      description: "",
      icon: "boxes",
      color: "#2563eb",
      attributes: [
        attr("title", "Titre", "text"),
        attr("cost", "Coût", "number"),
        attr("critical", "Critique", "boolean"),
      ],
    },
    expectedVersion: null,
  });
  for (let n = 1; n <= 2; n += 1)
    await request(`/inventories/${apps}/objects/${randomUUID()}`, "PUT", {
      values: { title: `Application ${n}`, cost: n * 10, critical: n === 1 },
      expectedVersion: null,
    });
  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port: 8212 });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (user, viewport = { width: 1440, height: 900 }) => {
    const context = await browser.newContext({ viewport });
    await context.addInitScript(() =>
      sessionStorage.setItem("scalengi.pseudoLocale", "1"),
    );
    await context.addCookies([
      {
        name: "scalengi_session",
        value: user.user.id,
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  };
  const page = await open(owner);
  await page.goto(`${origin}/#home`);
  const sidebar = page.locator("#scalengi-navigation");
  // The pseudo-language replaces the organization's French without changing it.
  await expect(sidebar.getByRole("link").first()).toContainText("⟦");
  await check(page, "accueil", { capture: true });
  // Notification center: the bell of the navigation and its panel.
  await page.locator(".notification-bell").click();
  await page.locator(".notification-panel").waitFor();
  await check(page, "notifications");
  await page.keyboard.press("Escape");

  for (const [hash, name] of [
    ["#processes", "processus"],
    ["#catalogs", "catalogues"],
    [`#catalogs/${catalog}`, "catalogue"],
    [`#inventory/${apps}`, "inventaire"],
    ["#feedbacks", "remontees"],
  ]) {
    await page.goto(`${origin}/${hash}`);
    // Wait for the page itself, not the loading notice.
    await expect(page.locator("main p.notice[role=status]")).toHaveCount(0, {
      timeout: 20000,
    });
    await expect(page.locator("main h1, main h2").first()).toContainText("⟦");
    await check(page, name, {
      capture: ["inventaire", "catalogue"].includes(name),
    });
  }
  // The catalog page with "Open down to", then the diagram creation
  // in place and the hierarchy import of the catalog's settings, in both steps.
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  await page.locator(".open-level").waitFor();
  await page.locator(".catalog-shortcuts .manage-shortcut").last().click();
  await page.locator(".diagram-creation").waitFor();
  await check(page, "creation-schema");
  await page.goto(`${origin}/#processes?catalogId=${catalog}&entry=${entry}`);
  await page.locator(".catalog-entry-diagram").waitFor();
  await check(page, "fiche-sans-schema");
  await page.goto(`${origin}/#settings/catalogs/${catalog}`);
  await page.locator(".catalog-settings .tabs button").last().click();
  const hierarchy = page.locator(".hierarchy-import");
  await hierarchy.waitFor();
  await check(page, "import-hierarchie");
  await hierarchy
    .locator("textarea")
    .fill(
      "Catégorie pseudo\tNiveau 1 pseudo\tNiveau 2 pseudo\nMacro pseudo\tVendre pseudo\tLivrer pseudo",
    );
  await hierarchy.locator(".form-actions button.primary").click();
  await hierarchy.locator(".hierarchy-preview").waitFor();
  await check(page, "import-hierarchie-apercu");
  // The verbatim analysis of the feedbacks: its bar, scope panel and cloud.
  await page.goto(`${origin}/#feedback-analysis`);
  await expect(page.locator(".scalengi-views-surface").first()).toBeVisible({
    timeout: 20000,
  });
  await page.waitForTimeout(800);
  await check(page, "analyse-remontees", { capture: true });

  // Every section an administrator sees: tool settings, then administration.
  for (const area of ["settings", "admin"]) {
    await page.goto(`${origin}/#${area}`);
    const tabs = page
      .locator("nav:not(.ag-paging-panel)")
      .filter({ has: page.getByRole("button") })
      .last()
      .getByRole("button");
    const count = await tabs.count();
    assert.ok(count >= 4, `${area} sections: ${count}`);
    for (let index = 0; index < count; index += 1) {
      await tabs.nth(index).click();
      await page.waitForTimeout(600);
      await check(
        page,
        `${area === "admin" ? "administration" : "parametres"}-${index + 1}`,
        {
          capture: true,
        },
      );
    }
  }
  // A changed card shows cancel and save in the page bar, and leaving
  // asks the one question; Escape stays, the page's cancel restores.
  await page.goto(`${origin}/#settings/organization`);
  await page.locator(".settings-card input[name='name']").fill("Pseudo");
  await page.locator(".page-bar-changes").waitFor();
  await page
    .locator("nav:not(.ag-paging-panel)")
    .filter({ has: page.getByRole("button") })
    .last()
    .getByRole("button")
    .nth(1)
    .click();
  await page.locator("dialog.unsaved-dialog").waitFor();
  await check(page, "question-modifications-non-enregistrees", {
    capture: true,
  });
  await page.keyboard.press("Escape");
  await page.locator(".page-bar-changes button").first().click();
  await page.locator(".page-bar-changes").waitFor({ state: "detached" });
  // What is created or edited opens in the panel on the right.
  await page.goto(`${origin}/#admin/members`);
  await page.locator(".settings-list .ag-row").first().click();
  await page.locator(".edit-panel").waitFor();
  await check(page, "administration-utilisateur");
  for (const [hash, name] of [
    ["#admin/functions", "administration-fonction"],
    ["#settings/odata", "parametres-jeton-odata"],
  ]) {
    await page.goto(`${origin}/${hash}`);
    await page.locator(".page-bar .primary").click();
    await page.locator(".edit-panel").waitFor();
    await check(page, name);
  }
  // The details of one audit event, beside the list.
  await page.goto(`${origin}/#admin/audit`);
  await page.locator(".audit-list .ag-row").first().click();
  await page.locator(".audit-panel").waitFor();
  // Labels and headings come from the catalog; the values are the event's own data.
  await check(page, "parametres-audit-detail", {
    recorded: "dl.audit-facts>dd",
  });
  // The layers of the metamodel, one layer created beforehand.
  {
    const { version } = await request("/inventory/layers");
    await request(`/inventory/layers/${randomUUID()}`, "PUT", {
      label: "Couche pseudo",
      expectedVersion: version,
    });
    await page.goto(`${origin}/#settings/metamodel`);
    const tabs = page.locator(".metamodel-settings .admin-bar .tabs button");
    // A new relation, with both texts and the links allowed.
    await tabs.nth(2).click();
    await page.locator(".metamodel-settings .primary").first().click();
    await page.locator(".relation-form").waitFor();
    await check(page, "parametres-metamodele-relation");
    await tabs.nth(3).click();
    await page.locator(".metamodel-settings .ag-row").first().waitFor();
    await check(page, "parametres-metamodele-couches", { capture: true });
  }

  // The editor around the canvas (host toolbar, inspector, versions); the canvas itself is the Modeling package.
  await page.goto(`${origin}/#modeling/${process}?mode=edit`);
  await expect(page.locator("[data-scalengi-package]").first()).toBeVisible({
    timeout: 20000,
  });
  await check(page, "editeur", { capture: true });
  // Import into the open canvas: file field, format and placement.
  await page.locator("button:has(svg.lucide-upload)").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await check(page, "import-canevas");
  await page.keyboard.press("Escape");
  // Guided presentation with its side cards and toggles.
  await page.locator(".workspace-mode button").nth(1).click();
  await page
    .locator(".modeling-reading-toolbar .modeling-tool-group button")
    .first()
    .click();
  await expect(page.locator(".presentation-aside")).toHaveCount(2, {
    timeout: 20000,
  });
  await check(page, "presentation", { capture: true });
  await page.keyboard.press("Escape");

  // Account dialog, then a member's view and a phone width.
  await page.goto(`${origin}/#home`);
  await page.locator(".account-menu > summary").click();
  await page.waitForTimeout(300);
  await check(page, "menu-compte");
  await page.locator(".account-menu").getByRole("button").first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await check(page, "compte", { capture: true });
  await page.keyboard.press("Escape");
  const phone = await open(member, { width: 390, height: 844 });
  for (const hash of [
    "#home",
    `#inventory/${apps}`,
    "#feedback-analysis",
    "#admin/members",
  ]) {
    await phone.goto(`${origin}/${hash}`);
    await phone.waitForTimeout(400);
    await check(phone, `mobile-${hash.slice(1).split("/")[0]}`, {
      capture: hash === "#home",
    });
  }

  assert.deepEqual(errors, []);
  assert.deepEqual(
    problems,
    [],
    `Textes hors catalogue :\n${problems.join("\n")}`,
  );
  console.log(
    `Pseudo-language browser passed: ${screens} screens walked (home, processes, catalogs, catalog levels and hierarchy import, inventory, feedback and its verbatim analysis, every tool settings and administration section with their side panels, editor around the canvas, canvas import, account, member on a phone) with every interface text from the catalogs; captures in reports/screenshots/pseudo-locale.`,
  );
} catch (error) {
  if (problems.length)
    console.error(
      `Textes hors catalogue avant l’échec :\n${problems.join("\n")}`,
    );
  throw error;
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "inventory_list_views",
      "saved_reports",
      "inventory_relations",
      "inventory_relation_types",
      "inventory_objects",
      "inventory_definitions",
      "audit_events",
      "modeling_sessions",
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
    users.map((user) => user.user.id),
  ]);
  await admin.end();
}
