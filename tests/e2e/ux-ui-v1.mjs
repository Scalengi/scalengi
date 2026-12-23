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
const users = ["Alice V1", "Bob V1"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `ux50-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const origin = "http://127.0.0.1:8250";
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
  process.env.SCALENGI_UX_CAPTURES ?? "reports/screenshots/ux-ui-v1",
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
      name: "Atelier V1",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
  });
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Parcours V1",
      libraryKeys: ["diagram"],
    })
  ).id;
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: users[1].user.id,
    permission: "view",
  });
  const process = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traiter une demande",
    })
  ).id;
  const initial = await request(`/processes/${process}/document`);
  const registry = createRegistryFromLibraries(bundledLibraries);
  const document = addNode(
    initial.document,
    registry,
    "core:activity",
    { x: 180, y: 160 },
    "Recevoir la demande",
  );
  const transaction = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: 0,
  });
  const sessionId = (
    await request(`/processes/${process}/document/live/sessions`, "POST", {})
  ).sessionId;
  const live = await request(
    `/processes/${process}/document/live/${sessionId}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(transaction),
    },
  );
  await request(`/processes/${process}/document/transactions`, "POST", {
    transaction,
    sessionId,
    locks: live.locks
      .filter((lock) => lock.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${process}/document/live/${sessionId}`, "DELETE");
  await app.listen({ host: "127.0.0.1", port: 8250 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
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
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // The fixture identity has no second factor service: an account of a single sign-on.
  await page.route("**/api/auth/second-factor", (route) =>
    route.fulfill({
      json: {
        available: false,
        applicable: false,
        enabled: false,
        enabledAt: null,
        recoveryCodesLeft: 0,
        required: false,
      },
    }),
  );
  await mkdir(captures, { recursive: true });
  const sidebar = page.locator("#scalengi-navigation");
  const width = () =>
    sidebar.evaluate((el) => el.getBoundingClientRect().width);
  const mode = () =>
    page.locator(".workspace-shell").getAttribute("data-navigation-mode");
  const expand = () =>
    sidebar
      .getByRole("button", { name: "Déplier la navigation", exact: true })
      .first()
      .click();
  const collapse = () =>
    sidebar
      .getByRole("button", { name: "Replier la navigation", exact: true })
      .first()
      .click();
  const openAccount = async () => {
    await sidebar.getByLabel("Compte et paramètres", { exact: true }).click();
    await sidebar
      .getByRole("button", { name: "Mon compte", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Mon compte", exact: true }),
    ).toBeVisible();
  };
  await page.goto(origin + "/#home");
  await expect.poll(width).toBe(256);
  await expect(
    sidebar.getByRole("link", { name: "Catalogues", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("link", { name: "Paramètres", exact: true }),
  ).toHaveCount(0);
  await expect(sidebar.locator(".navigation-width-toggle")).toHaveCount(0);
  await page.screenshot({
    path: resolve(captures, "accueil-ouvert.png"),
    animations: "disabled",
  });
  await sidebar.getByLabel("Compte et paramètres", { exact: true }).click();
  await sidebar
    .getByRole("link", { name: "Paramètres de l’outil", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Paramètres de l’outil", exact: true }),
  ).toBeVisible();
  await page.goto(origin + "/#home");
  const menuFrames = await page.evaluate(async () => {
    const samples = [];
    const started = performance.now();
    document.querySelector(".sidebar-rail").click();
    await new Promise((resolve) => {
      function sample() {
        samples.push(
          document.querySelector(".sidebar").getBoundingClientRect().width,
        );
        if (performance.now() - started < 380) requestAnimationFrame(sample);
        else resolve();
      }
      requestAnimationFrame(sample);
    });
    return samples;
  });
  assert(
    menuFrames.filter((width) => width > 59 && width < 253).length >= 3,
    "The visible menu must animate even when the operating system requests reduced motion and Scalengi is set to Fluides",
  );
  await expect.poll(width).toBe(56);
  await page.reload();
  await expect.poll(width).toBe(56);
  await page.goto(origin + `/#modeling/${process}?mode=edit`);
  await page.locator(".sd-workbench").waitFor();
  await expect(
    page.getByRole("button", { name: "Mode visualisation", exact: true }),
  ).toBeEnabled();
  async function measureToolbar(label) {
    return page.evaluate(async (label) => {
      const samples = [];
      const started = performance.now();
      document.querySelector(`[aria-label="${label}"]`).click();
      await new Promise((resolve) => {
        function sample() {
          const toolbar = document.querySelector(".modeling-drawing-toolbar");
          samples.push({
            time: performance.now() - started,
            width: toolbar.getBoundingClientRect().width,
            border: getComputedStyle(toolbar).borderLeftWidth,
          });
          if (performance.now() - started < 380) requestAnimationFrame(sample);
          else resolve();
        }
        requestAnimationFrame(sample);
      });
      return samples;
    }, label);
  }
  for (const label of ["Mode visualisation", "Mode édition"]) {
    const widths = await measureToolbar(label);
    const low = Math.min(widths[0].width, widths.at(-1).width),
      high = Math.max(widths[0].width, widths.at(-1).width);
    // The reading toolbar is about 30 px narrower than the drawing one.
    assert(high - low > 20, "Mode change must resize the painted toolbar");
    assert(
      widths.filter(
        (sample) => sample.width > low + 3 && sample.width < high - 3,
      ).length >= 3,
      "The painted border needs several intermediate frames, not just an animated wrapper",
    );
    assert(widths.every((sample) => sample.border === "1px"));
  }
  await expect(
    page.getByRole("toolbar", { name: "Outils de l’éditeur", exact: true }),
  ).toBeVisible();
  await expect(sidebar).toBeHidden();
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0);
  await expect(page.locator(".react-flow__attribution")).toHaveCount(0);
  await expect(page.locator(".sd-themed-stroke").first()).toHaveCSS(
    "stroke",
    "rgb(0, 0, 0)",
  );
  const viewport = () =>
    page.locator(".react-flow__viewport").getAttribute("style");
  const before = await viewport();
  const headerX = (await page.locator(".modeling-home").boundingBox()).x;
  const calls = [];
  const record = (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/"))
      calls.push(request.url());
  };
  page.on("request", record);
  await page.mouse.move(1, 450);
  await expect(sidebar).toBeVisible();
  await expect.poll(width).toBe(56);
  await expect
    .poll(async () =>
      Math.round(
        (await page.locator(".modeling-home").boundingBox()).x - headerX,
      ),
    )
    .toBe(56);
  assert.equal((await page.locator(".workspace-main").boundingBox()).x, 0);
  assert.equal(await viewport(), before);
  assert.equal(await mode(), "hidden");
  assert.equal(
    calls.filter(
      (url) =>
        !url.includes("/live") &&
        !url.includes("/journal") &&
        !url.includes("/context"),
    ).length,
    0,
  );
  page.off("request", record);
  await page.screenshot({
    path: resolve(captures, "canvas-survol-icones.png"),
    animations: "disabled",
  });
  await page.mouse.move(800, 500);
  await expect(sidebar).toBeHidden();
  await page.mouse.down();
  await page.mouse.move(1, 450);
  await page.waitForTimeout(220);
  await expect(sidebar).toBeHidden();
  await page.mouse.up();
  await page.mouse.move(100, 450);
  await page.mouse.move(1, 450);
  await expect(sidebar).toBeVisible();
  await expand();
  await expect.poll(width).toBe(256);
  await expect.poll(mode).toBe("expanded");
  await page.reload();
  await expect.poll(width).toBe(256);
  await collapse();
  await expect.poll(width).toBe(56);
  await page
    .getByRole("button", { name: "Masquer la navigation", exact: true })
    .click();
  await page.mouse.move(800, 500);
  await expect(sidebar).toBeHidden();
  await page.reload();
  await expect(sidebar).toBeHidden();
  await page
    .getByRole("button", { name: "Afficher la navigation", exact: true })
    .click();
  await expect.poll(width).toBe(56);
  await page.locator(".react-flow__node").first().click();
  await page.evaluate(() => {
    window.__ux50Canvas = document.querySelector(".react-flow");
  });
  const camera = await viewport();
  const revision = (await request(`/processes/${process}/document`)).revision;
  await openAccount();
  const account = page.getByRole("dialog", { name: "Mon compte", exact: true });
  assert.equal(await account.evaluate((el) => el.matches(":modal")), false);
  await expect(account.getByText("Densité", { exact: true })).toHaveCount(0);
  await expect
    .poll(async () => Math.round((await account.boundingBox()).x))
    .toBe(66);
  await expand();
  await expect
    .poll(async () => Math.round((await account.boundingBox()).x))
    .toBe(266);
  await collapse();
  await expect
    .poll(async () => Math.round((await account.boundingBox()).x))
    .toBe(66);
  const motionChoice = account.getByRole("combobox", { name: /^Animations/ });
  await expect(motionChoice).toHaveValue("full");
  for (const [choice, resolved] of [
    ["reduced", "reduced"],
    ["system", "reduced"],
    ["full", "full"],
  ]) {
    await motionChoice.selectOption(choice);
    await account
      .locator("form")
      .last()
      .getByRole("button", { name: "Enregistrer", exact: true })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-motion", resolved);
    // "system" resolves like "reduced": the attribute does not tell when it is saved.
    await expect
      .poll(async () => (await request("/workspace")).preferences.motion)
      .toBe(choice);
    const duration = await page
      .locator(".workspace-shell")
      .evaluate((el) => getComputedStyle(el).transitionDuration);
    assert.equal(duration, resolved === "full" ? "0.3s" : "0s");
  }
  const mapSwitch = account.getByRole("switch", {
    name: /Afficher la minicarte/,
  });
  await expect(mapSwitch).not.toBeChecked();
  await mapSwitch.check();
  await account
    .locator("form")
    .last()
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect(page.locator(".react-flow__minimap")).toHaveCount(1);
  assert(
    await page.evaluate(
      () => window.__ux50Canvas === document.querySelector(".react-flow"),
    ),
    "Saving a preference must not remount the canvas",
  );
  assert.equal(await viewport(), camera);
  await expect(page.locator(".react-flow__node.selected")).toHaveCount(1);
  assert.equal(
    (await request(`/processes/${process}/document`)).revision,
    revision,
  );
  assert.equal((await request("/workspace")).preferences.showMinimap, true);
  assert.equal(
    (await request("/workspace", "GET", undefined, users[1])).preferences
      .showMinimap,
    false,
  );
  // Failed persistence must keep the saved renderer state and the user's form choice.
  await page.route("**/api/v1/preferences", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "UNAVAILABLE" }),
    }),
  );
  await mapSwitch.uncheck();
  await account
    .locator("form")
    .last()
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect(account.getByRole("alert")).toBeVisible();
  await expect(mapSwitch).not.toBeChecked();
  await expect(page.locator(".react-flow__minimap")).toHaveCount(1);
  assert.equal((await request("/workspace")).preferences.showMinimap, true);
  await page.unroute("**/api/v1/preferences");
  await mapSwitch.check();
  await account
    .locator("form")
    .last()
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect(account.getByRole("alert")).toHaveCount(0);
  await page.screenshot({
    path: resolve(captures, "compte-minicarte-clair.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(account).toBeHidden();
  await expect(
    sidebar.getByLabel("Compte et paramètres", { exact: true }),
  ).toBeFocused();
  await openAccount();
  // Outside clicks still reach the page: opening the library closes the account.
  await page.getByRole("button", { name: "Bibliothèque", exact: true }).click();
  await expect(account).toBeHidden();
  await expect(page.locator(".sd-library-content")).toBeVisible();
  await page.getByRole("button", { name: "Bibliothèque", exact: true }).click();
  await openAccount();
  await account.getByRole("button", { name: "Sombre", exact: true }).click();
  await account
    .locator("form")
    .last()
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".sd-themed-stroke").first()).not.toHaveCSS(
    "stroke",
    "rgb(0, 0, 0)",
  );
  await page.screenshot({
    path: resolve(captures, "compte-minicarte-sombre.png"),
    animations: "disabled",
  });
  await account
    .getByRole("button", { name: "Fermer Mon compte", exact: true })
    .click();
  await page.reload();
  await expect(page.locator(".react-flow__minimap")).toHaveCount(1);
  // Persisted page and canvas choices do not replace each other.
  await page.goto(origin + "/#home");
  await expect.poll(width).toBe(56);
  await expand();
  await page.goto(origin + `/#modeling/${process}?mode=edit`);
  await expect.poll(mode).toBe("icons");
  // The canvas is on screen before the window shrinks to a phone, which hides the minimap.
  await expect(page.locator(".react-flow__minimap")).toHaveCount(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({
    path: resolve(captures, "canvas-portable.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sidebar).toBeHidden();
  await page
    .getByRole("button", { name: "Afficher la navigation", exact: true })
    .click();
  await openAccount();
  const box = await account.boundingBox();
  assert(box.x >= 0 && box.x + box.width <= 390);
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "compte-mobile.png"),
    animations: "disabled",
  });
  await account
    .getByRole("button", { name: "Fermer Mon compte", exact: true })
    .click();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect.poll(mode).toBe("icons");
  // A second browser receives account preferences, while its navigation starts from defaults.
  const other = await browser.newContext();
  await other.addCookies([
    { name: "scalengi_session", value: users[0].user.id, url: origin },
  ]);
  const otherPage = await other.newPage();
  await otherPage.goto(origin + `/#modeling/${process}?mode=edit`);
  await expect(otherPage.locator(".react-flow__minimap")).toHaveCount(1);
  // A fresh page has its pointer in the top-left corner, over the reveal edge:
  // Chromium may report it there once the layout settles, which peeks the navigation.
  await otherPage.mouse.move(640, 360);
  try {
    await expect(otherPage.locator("#scalengi-navigation")).toBeHidden();
  } catch (error) {
    // Which reveal kept the navigation: the shell's classes and the focused element.
    console.error(
      await otherPage.evaluate(() => ({
        shell: document.querySelector(".workspace-shell")?.className,
        focus: document.activeElement?.outerHTML.slice(0, 300),
        hash: location.hash,
        storage: { ...localStorage },
      })),
    );
    throw error;
  }
  await otherPage
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await otherPage
    .getByRole("button", { name: "Présentation", exact: true })
    .click();
  await expect(otherPage.locator(".modeling-page.is-presenting")).toBeVisible();
  await expect(otherPage.locator(".react-flow__minimap")).toHaveCount(0);
  await otherPage
    .getByRole("button", { name: "Quitter la présentation", exact: true })
    .click();
  await expect(otherPage.locator(".react-flow__minimap")).toHaveCount(1);
  await other.close();
  const touch = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  await touch.addCookies([
    { name: "scalengi_session", value: users[0].user.id, url: origin },
  ]);
  const touchPage = await touch.newPage();
  await touchPage.goto(origin + `/#modeling/${process}?mode=edit`);
  await expect(touchPage.locator("#scalengi-navigation")).toBeHidden();
  await touchPage
    .getByRole("button", { name: "Afficher la navigation", exact: true })
    .tap();
  await touchPage.getByLabel("Compte et paramètres", { exact: true }).tap();
  await touchPage
    .getByRole("button", { name: "Mon compte", exact: true })
    .tap();
  const touchDialog = touchPage.getByRole("dialog", {
    name: "Mon compte",
    exact: true,
  });
  await expect(touchDialog).toBeVisible();
  await touchPage.keyboard.press("Escape");
  await expect(touchDialog).toBeHidden();
  await touch.close();
  assert.deepEqual(errors, []);
  console.log(
    "UX/UI v1 browser passed: contextual/persistent navigation, 56px hover without camera move, drag guard, anchored non-modal account, live/personal minimap without remount/revision, dark/mobile and screenshots.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "audit_events",
      "favorites",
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
