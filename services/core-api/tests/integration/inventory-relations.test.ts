/**
 * Relations of the metamodel, read in both directions (ADR 0055): one link stored once,
 * changed from either side, with the rules of its relation and the rights on its two types.
 */
import { beforeAll, afterAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  type IdentitySession,
  inventoryLinksSchema,
  inventoryPageSchema,
  inventoryRelationCheckSchema,
  inventoryRelationsSchema,
  inventoryRepositorySchema,
} from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"],
  adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error("An isolated PostgreSQL database is required");
const database = createDatabase(url),
  admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "member", "outsider"].map((name) => ({
  user: {
    id: randomUUID(),
    email: `${randomUUID()}@scalengi.invalid`,
    displayName: name,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as IdentitySession[];
const [owner, member, outsider] = [users[0]!, users[1]!, users[2]!];
const origin = "http://localhost";
const app = await createApp(
  {},
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const user = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!user) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return user;
      },
    },
  },
);
let org: string, foreign: string;
const applications = randomUUID(),
  components = randomUUID();
const [crm, erp, wiki, postgres, redis] = Array.from({ length: 5 }, () =>
  randomUUID(),
) as [string, string, string, string, string];
const definition = (id: string, name: string, attributes: unknown[] = []) => ({
  id,
  name,
  description: "",
  icon: "boxes",
  color: "#2563eb",
  attributes: [
    {
      id: randomUUID(),
      key: "title",
      label: "Nom",
      type: "text",
      required: true,
    },
    ...attributes,
  ],
});
const relation = (changes: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  key: "components",
  sourceTypeId: applications,
  targetTypeId: components,
  forwardLabel: "utilise",
  reverseLabel: "est utilisé par" as string | null,
  description: "",
  targetsPerSource: "multiple",
  sourcesPerTarget: "multiple",
  targetRequired: false,
  sourceRequired: false,
  symmetric: false,
  acyclic: false,
  ...changes,
});
type Relation = ReturnType<typeof relation>;
const uses = relation();
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  organization = org,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
const saveRelation = (
  r: Relation,
  expectedVersion: number | null = null,
  user = owner,
) =>
  request(user, `/inventory/relations/${r.id}`, "PUT", {
    relation: r,
    expectedVersion,
  });
const relations = async (user = owner) =>
  inventoryRelationsSchema.parse(
    (await request(user, "/inventory/relations")).json(),
  );
const versionOf = async (id: string) =>
  (await relations()).relations.find((r) => r.id === id)!.version;
const path = (type: string, id: string) => `/inventories/${type}/objects/${id}`;
const links = async (type: string, id: string, user = owner) => {
  const response = await request(user, `${path(type, id)}/links`);
  expect(response.statusCode, response.body).toBe(200);
  return inventoryLinksSchema.parse(response.json()).groups;
};
type Change = {
  relationId: string;
  direction: "forward" | "reverse" | "both";
  objectId: string;
};
const change = (
  type: string,
  id: string,
  add: Change[],
  remove: Change[] = [],
  user = owner,
) => request(user, `${path(type, id)}/links`, "POST", { add, remove });
const read = async (type: string, id: string, user = owner) =>
  (await request(user, path(type, id))).json();
const create = async (type: string, id: string, title: string) => {
  const saved = await request(owner, path(type, id), "PUT", {
    values: { title },
    expectedVersion: null,
  });
  expect(saved.statusCode, saved.body).toBe(200);
};
const forward = (objectId: string, relationId = uses.id): Change => ({
  relationId,
  direction: "forward",
  objectId,
});
const reverse = (objectId: string, relationId = uses.id): Change => ({
  relationId,
  direction: "reverse",
  objectId,
});

beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect((await request(user, "/workspace")).statusCode).toBe(200);
  const organization = async (user: IdentitySession, name: string) =>
    (
      await request(user, "/organizations", "POST", {
        metamodel: "empty",
        name,
      })
    ).json().id as string;
  org = await organization(owner, "Relations");
  foreign = await organization(outsider, "Relations étrangères");
  await request(owner, "/members", "POST", {
    email: member.user.email,
    role: "member",
    roleIds: [],
  });
  // Edits objects, manages no type.
  const editor = (
    await request(owner, "/access-roles", "POST", {
      name: "Éditeurs",
      permissions: [
        "process.read",
        "inventory.read",
        "inventory.browse",
        "inventory.edit",
      ],
    })
  ).json().id as string;
  expect(
    (
      await request(owner, `/members/${member.user.id}`, "PUT", {
        role: "member",
        accessRoleId: editor,
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
  for (const [id, name] of [
    [applications, "Applications"],
    [components, "Composants"],
  ] as const)
    expect(
      (
        await request(owner, `/inventories/${id}`, "PUT", {
          definition: definition(id, name),
          expectedVersion: null,
        })
      ).statusCode,
    ).toBe(200);
  await create(applications, crm, "CRM");
  await create(applications, erp, "ERP");
  await create(applications, wiki, "Wiki");
  await create(components, postgres, "PostgreSQL");
  await create(components, redis, "Redis");
}, 20000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const table of [
    "inventory_permissions",
    "access_role_permissions",
    "inventory_list_views",
    "saved_reports",
    "inventory_relations",
    "inventory_relation_types",
    "inventory_objects",
    "inventory_definitions",
    "audit_events",
    "processes",
    "catalog_permissions",
    "categories",
    "catalogs",
    "role_members",
    "business_roles",
    "memberships",
    "access_roles",
    "organizations",
  ])
    await admin.query(
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=ANY($1::uuid[])`,
      [[org, foreign].filter(Boolean)],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("creates a relation with both texts, for metamodel managers only", async () => {
  expect((await saveRelation(uses, null, member)).statusCode).toBe(403);
  // The opposite text is part of the relation.
  expect((await saveRelation({ ...uses, reverseLabel: null })).statusCode).toBe(
    400,
  );
  const saved = await saveRelation(uses);
  expect(saved.statusCode, saved.body).toBe(200);
  const { relations: list } = inventoryRelationsSchema.parse(saved.json());
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ ...uses, version: 1, links: 0 });
  // The same sentence between the same types says nothing more.
  const twice = await saveRelation(
    relation({ key: "again", forwardLabel: "Utilise" }),
  );
  expect(twice.json().error).toBe("INVENTORY_RELATION_DUPLICATE");
  // An attribute cannot take the key either.
  const current = (await request(owner, "/inventories"))
    .json()
    .inventories.find((d: { id: string }) => d.id === applications);
  const { id, name, description, icon, color, attributes, version } = current;
  const taken = await request(owner, `/inventories/${applications}`, "PUT", {
    definition: {
      id,
      name,
      description,
      icon,
      color,
      attributes: [
        attributes[0],
        {
          id: randomUUID(),
          key: "components",
          label: "X",
          type: "text",
          required: false,
        },
      ],
    },
    expectedVersion: version,
  });
  expect(taken.json().error).toBe("ALREADY_EXISTS");
  // Another organization sees nothing of it.
  expect(
    (
      await request(outsider, "/inventory/relations", "GET", undefined, foreign)
    ).json().relations,
  ).toEqual([]);
});

it("keeps the relation among the attributes for earlier clients, read-only there", async () => {
  const current = (await request(owner, "/inventories"))
    .json()
    .inventories.find((d: { id: string }) => d.id === applications);
  expect(current.attributes[1]).toEqual({
    id: uses.id,
    key: "components",
    label: "utilise Composants",
    type: "relation",
    required: false,
    relationInventoryId: components,
    relationCardinality: "multiple",
  });
  const { id, name, description, icon, color, attributes, version } = current;
  const put = (list: unknown[], expectedVersion: number) =>
    request(owner, `/inventories/${applications}`, "PUT", {
      definition: { id, name, description, icon, color, attributes: list },
      expectedVersion,
    });
  const same = await put(attributes, version);
  expect(same.statusCode, same.body).toBe(200);
  const renamed = await put(
    [attributes[0], { ...attributes[1], label: "autre" }],
    version + 1,
  );
  expect(renamed.statusCode).toBe(409);
  expect(renamed.json().error).toBe("INVENTORY_RELATION_ROUTE");
  // Leaving it out removes nothing.
  expect((await put([attributes[0]], version + 1)).statusCode).toBe(200);
  expect((await relations()).relations).toHaveLength(1);
});

it("reads and changes one link from either side", async () => {
  const added = await change(applications, crm, [forward(postgres)]);
  expect(added.statusCode, added.body).toBe(200);
  const [seen] = await links(components, postgres);
  expect(seen).toMatchObject({
    relationId: uses.id,
    direction: "reverse",
    label: "est utilisé par",
    typeName: "Applications",
    total: 1,
    links: [{ id: crm, name: "CRM" }],
  });
  expect((await read(applications, crm)).values.components).toEqual([postgres]);
  // Twice the same link is one link, and changes no version.
  const before = (await read(applications, crm)).version;
  expect(
    (await change(applications, crm, [forward(postgres)])).statusCode,
  ).toBe(200);
  expect((await read(applications, crm)).version).toBe(before);
  // Two people, one on each side: neither change is lost.
  const [left, right] = await Promise.all([
    change(applications, crm, [forward(redis)], [], member),
    change(components, postgres, [reverse(erp)]),
  ]);
  expect([left.statusCode, right.statusCode]).toEqual([200, 200]);
  expect(
    (await links(components, postgres))[0]!.links.map((l) => l.name),
  ).toEqual(["CRM", "ERP"]);
  expect((await links(applications, crm))[0]!.links.map((l) => l.name)).toEqual(
    ["PostgreSQL", "Redis"],
  );
  // Removed from the component, gone from the application.
  expect(
    (await change(components, postgres, [], [reverse(crm)])).statusCode,
  ).toBe(200);
  expect((await read(applications, crm)).values.components).toEqual([redis]);
  // A form opened before that change cannot put the link back unnoticed.
  const stale = await request(owner, path(applications, crm), "PUT", {
    values: { title: "CRM", components: [postgres, redis] },
    expectedVersion: before,
  });
  expect(stale.json().error).toBe("INVENTORY_VERSION_CONFLICT");
  // Wrong side, object of another type, itself or unknown relation.
  for (const bad of [
    reverse(postgres),
    forward(erp),
    { ...forward(postgres), direction: "both" as const },
    forward(postgres, randomUUID()),
  ])
    expect((await change(applications, crm, [bad])).statusCode).toBe(400);
  const trail = await admin.query(
    "SELECT details FROM audit_events WHERE org_id=$1 AND action='inventory.object.links.saved' ORDER BY created_at",
    [org],
  );
  expect(trail.rows[0].details).toMatchObject({
    linksAdded: "utilise PostgreSQL",
  });
});

it("saves the values and the links of an object together", async () => {
  const item = await read(components, redis);
  const refused = await request(owner, path(components, redis), "PUT", {
    values: { title: "Redis 8" },
    links: { add: [reverse(randomUUID())], remove: [] },
    expectedVersion: item.version,
  });
  expect(refused.statusCode).toBe(400);
  expect((await read(components, redis)).values.title).toBe("Redis");
  const saved = await request(owner, path(components, redis), "PUT", {
    values: { title: "Redis 8" },
    links: { add: [reverse(wiki)], remove: [reverse(crm)] },
    expectedVersion: item.version,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect((await links(components, redis))[0]!.links.map((l) => l.name)).toEqual(
    ["Wiki"],
  );
});

it("filters a list on the links", async () => {
  const query = async (filter: object) =>
    inventoryPageSchema
      .parse(
        (
          await request(
            owner,
            `/inventories/${applications}/objects/query`,
            "POST",
            { filters: [{ field: "components", ...filter }] },
          )
        ).json(),
      )
      .items.map((item) => item.values["title"])
      .sort();
  expect(await query({ op: "includes_any", value: [redis] })).toEqual(["Wiki"]);
  expect(await query({ op: "empty" })).toEqual(["CRM"]);
  expect(await query({ op: "not_empty" })).toEqual(["ERP", "Wiki"]);
});

it("refuses rules the links do not fit and names the objects", async () => {
  await change(applications, wiki, [forward(postgres)]);
  const single = { ...uses, targetsPerSource: "single" };
  const version = await versionOf(uses.id);
  const check = inventoryRelationCheckSchema.parse(
    (
      await request(owner, `/inventory/relations/${uses.id}/check`, "POST", {
        relation: single,
        expectedVersion: version,
      })
    ).json(),
  );
  expect(check.blockers).toEqual([
    { reason: "targets", objects: [{ id: wiki, name: "Wiki" }], count: 1 },
  ]);
  const refused = await saveRelation(single, version);
  expect(refused.json().error).toBe("INVENTORY_RELATION_CONFLICT");
  // Required: the CRM has no component.
  expect(
    (await saveRelation({ ...uses, targetRequired: true }, version)).json()
      .error,
  ).toBe("INVENTORY_RELATION_CONFLICT");
  // Other types: not while links use the relation.
  expect(
    (
      await saveRelation(
        { ...uses, sourceTypeId: components, targetTypeId: applications },
        version,
      )
    ).json().error,
  ).toBe("INVENTORY_RELATION_CONFLICT");
  expect(await versionOf(uses.id)).toBe(version);
  await change(applications, wiki, [], [forward(postgres)]);
  expect((await saveRelation(single, version)).statusCode).toBe(200);
  // From now on one component each, refused from both sides.
  expect(
    (await change(applications, wiki, [forward(postgres)])).json().error,
  ).toBe("INVENTORY_RELATION_FULL");
  expect(
    (await change(components, postgres, [reverse(wiki)])).json().error,
  ).toBe("INVENTORY_RELATION_FULL");
  // Moving a link is a removal and an addition in one request.
  expect(
    (await change(applications, wiki, [forward(postgres)], [forward(redis)]))
      .statusCode,
  ).toBe(200);
  // Deleting needs an unused relation.
  expect(
    (
      await request(owner, `/inventory/relations/${uses.id}`, "DELETE", {
        expectedVersion: version + 1,
      })
    ).json().error,
  ).toBe("INVENTORY_RELATION_IN_USE");
  expect((await saveRelation(uses, version)).json().error).toBe(
    "INVENTORY_VERSION_CONFLICT",
  );
  expect((await saveRelation(uses, version + 1)).statusCode).toBe(200);
});

it("refuses to remove a required link", async () => {
  await change(applications, crm, [forward(redis)]);
  const required = { ...uses, targetRequired: true };
  expect(
    (await saveRelation(required, await versionOf(uses.id))).statusCode,
  ).toBe(200);
  expect(
    (await change(components, redis, [], [reverse(crm)])).json().error,
  ).toBe("INVENTORY_RELATION_REQUIRED");
  const orphan = await request(owner, path(applications, randomUUID()), "PUT", {
    values: { title: "Sans composant" },
    expectedVersion: null,
  });
  expect(orphan.json().error).toBe("INVENTORY_VALUE_INVALID");
  expect((await saveRelation(uses, await versionOf(uses.id))).statusCode).toBe(
    200,
  );
});

it("refuses loops through several objects", async () => {
  const parent = relation({
    key: "parent",
    targetTypeId: applications,
    forwardLabel: "a pour parent",
    reverseLabel: "est le parent de",
    targetsPerSource: "single",
    acyclic: true,
  });
  expect((await saveRelation(parent)).statusCode).toBe(200);
  const up = (id: string) => forward(id, parent.id);
  expect((await change(applications, crm, [up(erp)])).statusCode).toBe(200);
  expect((await change(applications, erp, [up(wiki)])).statusCode).toBe(200);
  expect((await change(applications, wiki, [up(crm)])).json().error).toBe(
    "INVENTORY_RELATION_LOOP",
  );
  // The same loop closed from the other side.
  expect(
    (await change(applications, crm, [reverse(wiki, parent.id)])).json().error,
  ).toBe("INVENTORY_RELATION_LOOP");
  // Both directions show on one object.
  const seen = (await links(applications, erp)).filter(
    (group) => group.relationId === parent.id,
  );
  expect(seen.map((g) => [g.direction, g.links[0]?.name])).toEqual([
    ["forward", "Wiki"],
    ["reverse", "CRM"],
  ]);
});

it("reads a symmetric relation the same way from both objects", async () => {
  const peer = relation({
    key: "peers",
    targetTypeId: applications,
    forwardLabel: "est connectée à",
    reverseLabel: null,
    symmetric: true,
  });
  expect((await saveRelation(peer)).statusCode).toBe(200);
  const both = (objectId: string): Change => ({
    relationId: peer.id,
    direction: "both",
    objectId,
  });
  expect((await change(applications, crm, [both(erp)])).statusCode).toBe(200);
  // The opposite link is the same link.
  expect((await change(applications, erp, [both(crm)])).statusCode).toBe(200);
  const count = async () =>
    (await relations()).relations.find((r) => r.id === peer.id)!.links;
  expect(await count()).toBe(1);
  for (const [id, other] of [
    [crm, erp],
    [erp, crm],
  ] as const)
    expect((await read(applications, id)).values.peers).toEqual([other]);
  // A plain save of one side with its values keeps the link.
  const item = await read(applications, erp);
  expect(
    (
      await request(owner, path(applications, erp), "PUT", {
        values: item.values,
        expectedVersion: item.version,
      })
    ).statusCode,
  ).toBe(200);
  expect(await count()).toBe(1);
  expect((await change(applications, erp, [], [both(crm)])).statusCode).toBe(
    200,
  );
  expect(await count()).toBe(0);
  // An object goes with the links neither end owns.
  const temporary = randomUUID();
  await create(applications, temporary, "Temporaire");
  await change(applications, crm, [both(temporary)]);
  const gone = await request(owner, path(applications, temporary), "DELETE", {
    expectedVersion: (await read(applications, temporary)).version,
  });
  expect(gone.statusCode, gone.body).toBe(200);
  expect(await count()).toBe(0);
});

it("exports both texts and still imports a file of the first format", async () => {
  const exported = await request(owner, "/inventory/export");
  const file = inventoryRepositorySchema.parse(exported.json());
  expect(file.schemaVersion).toBe(2);
  expect(file.relations).toHaveLength(3);
  expect(
    file.inventories.flatMap((d) => d.attributes).map((a) => a.type),
  ).not.toContain("relation");
  const send = (repository: unknown) =>
    request(
      outsider,
      "/inventory/import",
      "POST",
      { repository, mode: "merge" },
      foreign,
    );
  // Read back as is, links included.
  const back = await send(file);
  expect(back.statusCode, back.body).toBe(200);
  const seen = inventoryLinksSchema.parse(
    (
      await request(
        outsider,
        `${path(components, postgres)}/links`,
        "GET",
        undefined,
        foreign,
      )
    ).json(),
  );
  expect(seen.groups[0]!.links.map((l) => l.name)).toEqual(["ERP", "Wiki"]);
  // The first format: the relation is an attribute, with one text.
  const [type, one, two] = [randomUUID(), randomUUID(), randomUUID()];
  const dates = {
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
  };
  const early = {
    schemaVersion: 1,
    id: file.id,
    name: "Ancien fichier",
    ...dates,
    inventories: [
      {
        ...definition(type, "Serveurs", [
          {
            id: randomUUID(),
            key: "backup",
            label: "Secours",
            type: "relation",
            required: false,
            relationInventoryId: type,
            relationCardinality: "single",
          },
        ]),
        ...dates,
      },
    ],
    items: [
      {
        id: one,
        inventoryId: type,
        values: { title: "A", backup: two },
        ...dates,
      },
      { id: two, inventoryId: type, values: { title: "B" }, ...dates },
    ],
  };
  const imported = await send(early);
  expect(imported.statusCode, imported.body).toBe(200);
  const list = inventoryRelationsSchema.parse(
    (
      await request(outsider, "/inventory/relations", "GET", undefined, foreign)
    ).json(),
  ).relations;
  expect(list.find((r) => r.sourceTypeId === type)).toMatchObject({
    forwardLabel: "Secours",
    reverseLabel: null,
    links: 1,
  });
  // A file cannot bring what the rules refuse.
  const loop = { ...file, inventories: [], relations: [] };
  const parent = file.relations!.find((r) => r.key === "parent")!;
  const swap = new Map(file.items.map((item) => [item.id, randomUUID()]));
  const text = JSON.stringify({
    ...loop,
    items: file.items
      .filter((item) => item.inventoryId === applications)
      .map((item) => ({
        ...item,
        values: {
          title: item.values["title"],
          ...(item.id === wiki ? { [parent.key]: crm } : {}),
          ...(item.id === crm ? { [parent.key]: wiki } : {}),
        },
      })),
  }).replace(new RegExp([...swap.keys()].join("|"), "g"), (id) =>
    swap.get(id)!,
  );
  expect((await send(JSON.parse(text))).json().error).toBe(
    "INVENTORY_RELATION_INVALID",
  );
});

it("shows neither the links nor their number without both inventories", async () => {
  expect(
    (
      await request(owner, `/inventories/${components}/access`, "PUT", {
        restricted: true,
      })
    ).statusCode,
  ).toBe(200);
  // Counts are for metamodel managers.
  const seen = await relations(member);
  expect(seen.canEdit).toBe(false);
  expect(seen.relations.map((r) => [r.key, r.links])).toEqual([
    ["parent", null],
    ["peers", null],
  ]);
  const groups = await links(applications, crm, member);
  expect(groups.map((g) => g.relationId)).not.toContain(uses.id);
  const item = await request(member, path(applications, crm));
  expect(item.body).not.toContain(redis);
  expect(
    (await request(member, `${path(components, redis)}/links`)).statusCode,
  ).toBe(404);
  expect(
    (await change(applications, crm, [forward(postgres)], [], member))
      .statusCode,
  ).toBe(400);
  // Saving the visible part keeps the hidden link.
  const { values, version } = item.json();
  expect(
    (
      await request(member, path(applications, crm), "PUT", {
        values,
        expectedVersion: version,
      })
    ).statusCode,
  ).toBe(200);
  expect((await read(applications, crm)).values.components).toEqual([redis]);
  // Reading the target is enough; writing the source is what counts.
  await request(owner, `/inventories/${components}/permissions`, "POST", {
    userId: member.user.id,
    roleId: null,
    permission: "view",
  });
  expect(
    (await change(components, postgres, [reverse(crm)], [], member)).statusCode,
  ).toBe(200);
  await request(owner, `/inventories/${applications}/access`, "PUT", {
    restricted: true,
  });
  await request(owner, `/inventories/${applications}/permissions`, "POST", {
    userId: member.user.id,
    roleId: null,
    permission: "view",
  });
  const [group] = await links(components, postgres, member);
  expect(group!.editable).toBe(false);
  expect(
    (await change(components, postgres, [], [reverse(crm)], member)).statusCode,
  ).toBe(403);
  // The runtime role reads nothing of another organization, whatever it asks.
  expect(
    (
      await request(
        outsider,
        `/inventory/relations/${uses.id}/check`,
        "POST",
        { relation: { ...uses, id: randomUUID() }, expectedVersion: null },
        foreign,
      )
    ).statusCode,
  ).toBe(400);
});

it("keeps a type that holds relations only readable, exportable and editable", async () => {
  // 1.3.0 allowed a type without any other attribute; an earlier file still brings one.
  const [type, target] = [randomUUID(), randomUUID()];
  const now = new Date().toISOString();
  const dates = { createdAt: now, updatedAt: now };
  const imported = await request(owner, "/inventory/import", "POST", {
    repository: {
      schemaVersion: 1,
      id: org,
      name: "Relations seules",
      ...dates,
      inventories: [
        { ...definition(target, "Sites"), ...dates },
        {
          ...definition(type, "Regroupements"),
          attributes: [
            {
              id: randomUUID(),
              key: "members",
              label: "Membres",
              type: "relation",
              required: false,
              relationInventoryId: target,
              relationCardinality: "multiple",
            },
          ],
          ...dates,
        },
      ],
      items: [],
    },
    mode: "merge",
  });
  expect(imported.statusCode, imported.body).toBe(200);
  const exported = await request(owner, "/inventory/export");
  expect(exported.statusCode, exported.body).toBe(200);
  const stored = inventoryRepositorySchema
    .parse(exported.json())
    .inventories.find((d) => d.id === type);
  expect(stored!.attributes).toEqual([]);
  const attributes = async (user: IdentitySession) => {
    const list = await request(user, "/inventories");
    expect(list.statusCode, list.body).toBe(200);
    return (
      list.json().inventories as { id: string; attributes: unknown[] }[]
    ).find((d) => d.id === type)!.attributes;
  };
  expect(await attributes(member)).toHaveLength(1);
  // A reader who may not open the target sees the type without its relation.
  await request(owner, `/inventories/${target}/access`, "PUT", {
    restricted: true,
  });
  expect(await attributes(member)).toEqual([]);
  const held = (await relations()).relations.find(
    (r) => r.sourceTypeId === type,
  )!;
  const removed = await request(
    owner,
    `/inventory/relations/${held.id}`,
    "DELETE",
    { expectedVersion: held.version },
  );
  expect(removed.statusCode, removed.body).toBe(200);
  expect(await attributes(owner)).toEqual([]);
});
