import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import type { IdentitySession } from "@scalengi/contracts";
import { workspaceSchema } from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";

/**
 * Open source core edition (ADR 0030): run against a binary built with
 * `cargo build --no-default-features` and `SCALENGI_CORE_EDITION=1`. Inventory and
 * Views belong to the core and keep their organization switches (ADR 0034).
 * The full edition keeps its own module scenarios.
 */
const core = process.env["SCALENGI_CORE_EDITION"] === "1";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const owner = {
  user: {
    id: randomUUID(),
    email: `owner-${randomUUID()}@scalengi.invalid`,
    displayName: "owner",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
} as IdentitySession;
const origin = "http://localhost";

describe.skipIf(!core)("core edition without optional extensions", () => {
  const database = createDatabase(url);
  const admin = new pg.Pool({ connectionString: adminUrl });
  let app: Awaited<ReturnType<typeof createApp>>;
  let organization: string;
  const request = (
    path: string,
    method: "GET" | "POST" | "PUT" = "GET",
    body?: unknown,
  ) =>
    app.inject({
      url: "/api/v1" + path,
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        cookie: `scalengi_session=${owner.user.id}`,
        origin,
        "x-csrf-token": owner.csrfToken,
        ...(organization ? { "x-organization-id": organization } : {}),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
  beforeAll(async () => {
    await database.ready();
    app = await createApp(
      {},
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
          async relay() {
            throw new Error("No identity relay in this isolated API fixture");
          },
        },
      },
    );
    expect((await request("/workspace")).statusCode).toBe(200);
    // Inventory is in the core: the enterprise metamodel is installed (ADR 0034).
    const created = await request("/organizations", "POST", {
      metamodel: "enterprise",
      name: "Édition core",
    });
    expect(created.statusCode, created.body).toBe(200);
    organization = created.json().id;
  }, 15000);
  afterAll(async () => {
    await app.close();
    await database.close();
    for (const table of [
      "saved_reports",
      "inventory_relations",
      "inventory_relation_types",
      "inventory_objects",
      "inventory_definitions",
      "audit_events",
      "business_roles",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"} = $1`,
        [organization],
      );
    await admin.query("DELETE FROM accounts WHERE id=$1", [owner.user.id]);
    await admin.end();
  });

  it("reports Inventory installed and the optional modules disabled", async () => {
    const workspace = workspaceSchema.parse(
      (await request("/workspace")).json(),
    );
    expect(
      workspace.organizations.find((o) => o.id === organization)?.modules,
    ).toEqual({
      inventory: true,
      feedback: false,
      cases: false,
    });
    const platform = (await request("/platform")).json();
    expect(platform.modules.map((m: { id: string }) => m.id)).toEqual([
      "scalengi.modeling",
      "scalengi.inventory",
    ]);
    const inventories = await request("/inventories");
    expect(inventories.statusCode, inventories.body).toBe(200);
    expect(inventories.json().inventories.length).toBeGreaterThan(0);
  });

  it("lets the organization switch Inventory off and on", async () => {
    for (const [module, path] of [["inventory", "/inventories"]] as const) {
      const off = await request("/organization/modules", "PUT", {
        module,
        enabled: false,
      });
      expect(off.statusCode, off.body).toBe(200);
      const refused = await request(path);
      expect(refused.statusCode, path).toBe(403);
      expect(refused.json().error).toBe("MODULE_DISABLED");
      const on = await request("/organization/modules", "PUT", {
        module,
        enabled: true,
      });
      expect(on.statusCode, on.body).toBe(200);
      expect((await request(path)).statusCode, path).toBe(200);
    }
  });

  it("refuses to enable a module that is not installed", async () => {
    // Views was removed: its switch is no longer offered.
    for (const module of ["telemetry", "feedback", "cases", "views"]) {
      const response = await request("/organization/modules", "PUT", {
        module,
        enabled: true,
      });
      expect(response.statusCode, module).toBe(409);
      expect(response.json().error).toBe("MODULE_NOT_INSTALLED");
    }
  });

  it("closes the optional APIs and the machine ingestion route", async () => {
    for (const path of [
      "/feedbacks",
      "/feedback-reports",
      `/processes/${randomUUID()}/cases`,
    ]) {
      const response = await request(path);
      expect(response.statusCode, path).toBe(403);
      expect(response.json().error).toBe("MODULE_DISABLED");
    }
    // Telemetry is a separate extension: its routes do not exist in this binary.
    expect((await request("/variables")).statusCode).toBe(404);
    const ingestion = await app.inject({
      url: "/api/v1/telemetry/ingest",
      method: "POST",
      headers: {
        authorization: `Bearer ${"x".repeat(101)}`,
        "content-type": "application/json",
      },
      payload: JSON.stringify({ observations: [] }),
    });
    expect(ingestion.statusCode).toBe(404);
  });
});
