// Escalation through
// functions, instance-level creation and attachment, directory and history hidden from
// readers, feed token lifecycle, obsolete permissions.
import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import type { IdentitySession } from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
import { circuitBody } from "../support/validation.js";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const names = [
  "owner",
  "delegate",
  "reader",
  "free",
  "elsewhere",
  "analyst",
] as const;
const users = names.map((name) => ({
  user: {
    id: randomUUID(),
    email: `escal-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `C1 ${name}`,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, delegate, reader, free, elsewhere, analyst] = users as [
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
];
// Only the owner administers the instance.
const instanceAdmins = new Set([owner.user.id]);
const origin = "http://localhost";
const app = await createApp(
  {},
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const value = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!value) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return value;
      },
      instanceAdmin: (session) => instanceAdmins.has(session.user.id),
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
    },
  },
);
let organization = "";
let other = "";
let catalog = "";
let diagram = "";
let dsi = "";
let delegateRole = "";
function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  org: string | undefined = organization,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
async function feed(path: string, token: string) {
  const response = await fetch(`${app.base}/odata/v1/${path}`, {
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
  });
  return response.status;
}
async function systemRole(key: string) {
  const roles = (await request(owner, "/access-roles")).json().roles as {
    id: string;
    systemKey: string | null;
  }[];
  return roles.find((r) => r.systemKey === key)!.id;
}
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect(
      (await request(user, "/workspace", "GET", undefined, undefined))
        .statusCode,
    ).toBe(200);
  const created = await request(
    owner,
    "/organizations",
    "POST",
    { metamodel: "empty", name: "Access escalation" },
    undefined,
  );
  expect(created.statusCode, created.body).toBe(200);
  organization = created.json().id;
  other = (
    await request(
      owner,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Autre organisation C1" },
      undefined,
    )
  ).json().id;
  // `elsewhere` belongs to the other organization only.
  expect(
    (
      await request(
        owner,
        "/members",
        "POST",
        { email: elsewhere.user.email, role: "member" },
        other,
      )
    ).statusCode,
  ).toBe(200);
  catalog = (
    await request(owner, "/catalogs", "POST", { name: "Architecture du SI" })
  ).json().id;
  diagram = (
    await request(owner, `/catalogs/${catalog}/processes`, "POST", {
      name: "Cartographie applicative",
      status: "active",
    })
  ).json().id;
  dsi = (await request(owner, "/roles", "POST", { name: "DSI" })).json().id;
  expect(
    (
      await request(owner, `/catalogs/${catalog}/permissions`, "POST", {
        userId: null,
        roleId: dsi,
        permission: "manage",
      })
    ).statusCode,
  ).toBe(200);
  delegateRole = (
    await request(owner, "/access-roles", "POST", {
      name: "Gestion des comptes",
      // The member set plus members.manage: a delegate hands out the Member and Reader
      // roles (ADR 0039) but not the rights of functions.
      permissions: [
        "process.read",
        "process.edit",
        "process.export",
        "process.share",
        "process.versions",
        "process.comment",
        "catalog.create_process",
        "catalog.import",
        "catalog.configure",
        "inventory.read",
        "inventory.browse",
        "members.manage",
      ],
    })
  ).json().id;
  for (const [user, accessRoleId] of [
    [delegate, delegateRole],
    [reader, await systemRole("viewer")],
    [analyst, await systemRole("member")],
  ] as const)
    expect(
      (
        await request(owner, "/members", "POST", {
          email: user.user.email,
          role: "member",
          accessRoleId,
        })
      ).statusCode,
    ).toBe(200);
  // The reader reads the catalogue.
  expect(
    (
      await request(owner, `/catalogs/${catalog}/permissions`, "POST", {
        userId: reader.user.id,
        roleId: null,
        permission: "view",
      })
    ).statusCode,
  ).toBe(200);
});
afterAll(async () => {
  await app.close();
  await database.close();
  // Every tenant table, in as many passes as foreign keys between them need.
  const tables = (
    await admin.query(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='org_id'",
    )
  ).rows.map((r: { table_name: string }) => r.table_name);
  const orgs = [organization, other].filter(Boolean);
  for (let pass = 0; pass < 6; pass++)
    for (const table of tables)
      await admin
        .query(`DELETE FROM ${table} WHERE org_id=ANY($1::uuid[])`, [orgs])
        .catch(() => undefined);
  await admin.query("DELETE FROM organizations WHERE id=ANY($1::uuid[])", [
    orgs,
  ]);
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("a delegated manager never hands out the rights of a function they do not hold", async () => {
  const before = (await request(delegate, "/catalogs")).json();
  expect(JSON.stringify(before)).not.toContain(catalog);
  const self = await request(delegate, `/members/${delegate.user.id}`, "PUT", {
    role: "member",
    accessRoleId: delegateRole,
    roleIds: [dsi],
  });
  expect(self.statusCode, self.body).toBe(403);
  expect(self.json().error).toBe("FUNCTION_RIGHTS_NOT_HELD");
  const forOther = await request(
    delegate,
    `/members/${analyst.user.id}`,
    "PUT",
    {
      role: "member",
      accessRoleId: await systemRole("member"),
      roleIds: [dsi],
    },
  );
  expect(forOther.statusCode).toBe(403);
  expect(
    JSON.stringify((await request(delegate, "/catalogs")).json()),
  ).not.toContain(catalog);
  // A function without rights, or one the delegate holds already, can be given.
  const plain = (
    await request(owner, "/roles", "POST", { name: "Qualité" })
  ).json().id;
  expect(
    (
      await request(delegate, `/members/${analyst.user.id}`, "PUT", {
        role: "member",
        accessRoleId: await systemRole("member"),
        roleIds: [plain],
      })
    ).statusCode,
  ).toBe(200);
  // The administrator still can.
  expect(
    (
      await request(owner, `/members/${analyst.user.id}`, "PUT", {
        role: "member",
        accessRoleId: await systemRole("member"),
        roleIds: [plain, dsi],
      })
    ).statusCode,
  ).toBe(200);
  // Once the delegate is in DSI, keeping DSI on someone else is no escalation.
  expect(
    (
      await request(owner, `/members/${delegate.user.id}`, "PUT", {
        role: "member",
        accessRoleId: delegateRole,
        roleIds: [dsi],
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(delegate, `/members/${analyst.user.id}`, "PUT", {
        role: "member",
        accessRoleId: await systemRole("member"),
        roleIds: [dsi],
      })
    ).statusCode,
  ).toBe(200);
  await request(owner, `/members/${delegate.user.id}`, "PUT", {
    role: "member",
    accessRoleId: delegateRole,
    roleIds: [],
  });
});

it("organizations and other organizations' accounts belong to instance administrators", async () => {
  const refused = await request(
    delegate,
    "/organizations",
    "POST",
    { metamodel: "empty", name: "Organisation perso" },
    undefined,
  );
  expect(refused.statusCode).toBe(403);
  expect(refused.json().error).toBe("INSTANCE_ADMIN_REQUIRED");
  // A delegated manager attaches a free account, but an account of another organization
  // answers exactly like an unknown address.
  const elsewhereAnswer = await request(delegate, "/members", "POST", {
    email: elsewhere.user.email,
    role: "member",
    accessRoleId: await systemRole("viewer"),
  });
  const unknownAnswer = await request(delegate, "/members", "POST", {
    email: `inconnu-${randomUUID()}@scalengi.invalid`,
    role: "member",
    accessRoleId: await systemRole("viewer"),
  });
  expect(elsewhereAnswer.statusCode).toBe(404);
  expect(unknownAnswer.statusCode).toBe(404);
  expect(elsewhereAnswer.json().error).toBe(unknownAnswer.json().error);
  expect(
    (
      await request(delegate, "/members", "POST", {
        email: free.user.email,
        role: "member",
        accessRoleId: await systemRole("viewer"),
      })
    ).statusCode,
  ).toBe(200);
  // The instance administrator attaches the account of another organization.
  expect(
    (
      await request(owner, "/members", "POST", {
        email: elsewhere.user.email,
        role: "member",
        accessRoleId: await systemRole("viewer"),
      })
    ).statusCode,
  ).toBe(200);
});

it("a reader sees neither history nor directory", async () => {
  const context = (
    await request(owner, `/processes/${diagram}/context`)
  ).json();
  const published = await request(
    owner,
    `/processes/${diagram}/draft/publish`,
    "POST",
    { requestId: randomUUID() },
  );
  expect(published.statusCode, published.body).toBe(200);
  const version = (await request(owner, `/processes/${diagram}/draft`)).json()
    .published.id as string;
  for (const path of [
    `/processes/${diagram}/history?search=&page=1&limit=20`,
    `/processes/${diagram}/history/${version}`,
    `/processes/${diagram}/draft`,
    `/processes/${diagram}/history/${version}/restore-preview`,
    `/processes/${diagram}/document/commits?after=0`,
    `/processes/${diagram}/responsibility-subjects`,
    "/roles",
    "/roles/search?search=&page=1&limit=20",
  ]) {
    const response = await request(reader, path);
    expect(response.statusCode, path).toBe(403);
  }
  // Administration refuses before reading the body: a malformed request from someone
  // without the right gets 403, not a validation detail.
  for (const [path, method] of [
    ["/roles", "POST"],
    ["/access-roles", "POST"],
  ] as const) {
    const response = await request(reader, path, method, { unexpected: true });
    expect(response.statusCode, path).toBe(403);
  }
  expect(
    (await request(reader, `/processes/${diagram}/document`)).statusCode,
  ).toBe(200);
  // The circuit shows its validators by name, never the whole directory.
  expect(
    (
      await request(
        owner,
        `/catalogs/${context.process.catalogId}/validation`,
        "PUT",
        circuitBody({
          revision: 0,
          enabled: true,
          steps: [
            {
              name: "Architecture",
              validators: [{ subjectType: "user", subjectId: analyst.user.id }],
            },
          ],
          authorCanValidate: false,
          multiStepValidator: false,
          categories: [],
        }),
      )
    ).statusCode,
  ).toBe(200);
  // The entry is published: its readers see the circuit, which names only its validators.
  const seen = await request(reader, `/processes/${diagram}/validation`);
  expect(seen.statusCode).toBe(200);
  expect(JSON.stringify(seen.json())).not.toContain("C1 delegate");
  const circuit = (
    await request(owner, `/processes/${diagram}/validation`)
  ).json();
  expect(circuit.subjects.members).toEqual([
    { id: analyst.user.id, name: "C1 analyst" },
  ]);
  expect(circuit.subjects.roles).toEqual([]);
  expect(JSON.stringify(circuit)).not.toContain("C1 delegate");
  // The whole directory is offered where the circuit is configured, to Gérer.
  const full = (
    await request(owner, `/catalogs/${context.process.catalogId}/validation`)
  ).json();
  expect(full.subjects.members.length).toBeGreaterThan(2);
  // The owner keeps every route.
  for (const path of [
    `/processes/${diagram}/history?search=&page=1&limit=20`,
    `/processes/${diagram}/history/${version}`,
    `/processes/${diagram}/draft`,
    `/processes/${diagram}/document/commits?after=0`,
    "/roles",
  ])
    expect((await request(owner, path)).statusCode, path).toBe(200);
  // A reader named validator sees the version waiting for them, and only that one.
  expect(
    (
      await request(
        owner,
        `/catalogs/${context.process.catalogId}/validation`,
        "PUT",
        circuitBody({
          revision: 1,
          enabled: true,
          steps: [
            {
              name: "Lecture",
              validators: [{ subjectType: "user", subjectId: reader.user.id }],
            },
          ],
          authorCanValidate: false,
          multiStepValidator: false,
          categories: [],
        }),
      )
    ).statusCode,
  ).toBe(200);
  // The draft must differ from the version in force to be submitted.
  expect(
    (
      await request(
        owner,
        `/catalogs/${context.process.catalogId}/processes/${diagram}`,
        "PUT",
        {
          name: context.process.name,
          description: context.process.description.endsWith(".")
            ? context.process.description.slice(0, -1)
            : `${context.process.description}.`.slice(0, 2000),
          categoryId: context.process.categoryId,
          status: context.process.status,
          version: (
            await request(owner, `/processes/${diagram}/context`)
          ).json().process.version,
        },
      )
    ).statusCode,
  ).toBe(200);
  const submitted = await request(
    owner,
    `/processes/${diagram}/draft/submit`,
    "POST",
    { requestId: randomUUID() },
  );
  expect(submitted.statusCode, submitted.body).toBe(200);
  const pending = await request(reader, `/processes/${diagram}/draft`);
  expect(pending.statusCode, pending.body).toBe(200);
  const proposal = pending.json().proposal.id as string;
  expect(proposal).not.toBe(version);
  expect(
    (await request(reader, `/processes/${diagram}/history/${proposal}`))
      .statusCode,
  ).toBe(200);
  // The validator compares the proposal with the version in force, nothing older,
  // and never the work in progress.
  expect(
    (await request(reader, `/processes/${diagram}/history/${version}`))
      .statusCode,
  ).toBe(200);
  expect(
    (await request(reader, `/processes/${diagram}/history?page=1&limit=20`))
      .statusCode,
  ).toBe(403);
  expect(
    (await request(reader, `/processes/${diagram}/document/commits?after=0`))
      .statusCode,
  ).toBe(403);
});

it("feed tokens follow the member and their managers", async () => {
  const created = await request(analyst, "/odata/tokens", "POST", {
    name: "Power BI",
    expiresInDays: 30,
  });
  expect(created.statusCode, created.body).toBe(200);
  const { token, record } = created.json() as {
    token: string;
    record: { id: string };
  };
  expect(await feed("$metadata", token)).toBe(200);
  expect(await feed(`catalog/${randomUUID()}/$metadata`, token)).toBe(404);
  // The organization's tokens, without their secret, for the people who manage members.
  const listed = await request(delegate, "/odata/organization-tokens");
  expect(listed.statusCode, listed.body).toBe(200);
  expect(listed.body).not.toContain(token);
  expect(
    listed
      .json()
      .tokens.some(
        (t: { id: string; member: { id: string } }) =>
          t.id === record.id && t.member.id === analyst.user.id,
      ),
  ).toBe(true);
  expect((await request(reader, "/odata/organization-tokens")).statusCode).toBe(
    403,
  );
  // Losing process.read: 401 everywhere, but one's own tokens stay listable and revocable.
  const noRead = (
    await request(owner, "/access-roles", "POST", {
      name: "Sans lecture",
      permissions: ["inventory.read"],
    })
  ).json().id;
  await request(owner, `/members/${analyst.user.id}`, "PUT", {
    role: "member",
    accessRoleId: noRead,
    roleIds: [],
  });
  expect(await feed("$metadata", token)).toBe(401);
  expect(await feed("Diagrams", token)).toBe(401);
  expect((await request(analyst, "/odata/tokens")).statusCode).toBe(200);
  await request(owner, `/members/${analyst.user.id}`, "PUT", {
    role: "member",
    accessRoleId: await systemRole("member"),
    roleIds: [],
  });
  expect(await feed("$metadata", token)).toBe(200);
  // Deactivation revokes; reactivation does not bring the token back.
  expect(
    (
      await request(owner, `/members/${analyst.user.id}/active`, "PUT", {
        active: false,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(owner, `/members/${analyst.user.id}/active`, "PUT", {
        active: true,
      })
    ).statusCode,
  ).toBe(200);
  expect(await feed("$metadata", token)).toBe(401);
  // A manager revokes a member's token.
  const second = (
    await request(analyst, "/odata/tokens", "POST", {
      name: "Excel",
      expiresInDays: 30,
    })
  ).json() as { token: string; record: { id: string } };
  expect(await feed("$metadata", second.token)).toBe(200);
  expect(
    (
      await request(
        delegate,
        `/odata/organization-tokens/${second.record.id}`,
        "DELETE",
      )
    ).statusCode,
  ).toBe(200);
  expect(await feed("$metadata", second.token)).toBe(401);
});

it("obsolete permissions are no longer stored nor returned", async () => {
  const workspace = (
    await request(reader, "/workspace", "GET", undefined, undefined)
  ).json();
  const permissions = workspace.organizations.find(
    (o: { id: string }) => o.id === organization,
  ).permissions as string[];
  expect(permissions).toContain("process.read");
  expect(
    permissions.filter(
      (p) =>
        p.startsWith("cases.") || p.startsWith("reports.") || p === "data.read",
    ),
  ).toEqual([]);
});
