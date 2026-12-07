// Native Rust diagnostic. SQL/lock instrumentation from the historical TS server is unavailable; those metrics are null.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { writeFile } from "node:fs/promises";
import { createApp } from "../rust-app.ts";
import { createDatabase } from "../support/database.ts";
import { FixtureIdentityError } from "../support/identity.ts";
import {
  addNode,
  createTransaction,
  createRegistryFromLibraries,
} from "@scalengi/modeling/core";
import { bundledLibraries } from "@scalengi/modeling/libraries";

assert.equal(
  process.env.SCALENGI_DISPOSABLE_BENCHMARK,
  "yes",
  "Explicit disposable database acknowledgement required",
);
const { TEST_DATABASE_URL, TEST_ADMIN_DATABASE_URL } = process.env;
for (const url of [TEST_DATABASE_URL, TEST_ADMIN_DATABASE_URL]) {
  assert(url, "Disposable database URL required");
  assert(
    ["127.0.0.1", "localhost"].includes(new URL(url).hostname),
    "Local disposable database only",
  );
}
const requireService = createRequire(
  new URL("../../package.json", import.meta.url),
);
const pg = requireService("pg");
const admin = new pg.Pool({ connectionString: TEST_ADMIN_DATABASE_URL });
const users = Array.from(
  { length: process.argv.includes("--smoke") ? 2 : 80 },
  (_, i) => ({
    user: {
      id: randomUUID(),
      email: `bench-${randomUUID()}@scalengi.invalid`,
      displayName: `Compte ${i}`,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }),
);
const origin = "http://localhost";
const identity = {
  async ready() {},
  async session(cookie) {
    const user = users.find((u) => cookie === `scalengi_session=${u.user.id}`);
    if (!user) throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return user;
  },
  async relay() {
    throw new Error("Benchmark fixture only");
  },
};
let active;
const databases = [
  createDatabase(TEST_DATABASE_URL),
  createDatabase(TEST_DATABASE_URL),
];
const apps = await Promise.all(
  databases.map((database) => createApp({}, { database, origin, identity })),
);
const organizations = [];
const rows = [];
function headers(user, organization) {
  return {
    cookie: `scalengi_session=${user.user.id}`,
    origin,
    "x-csrf-token": user.csrfToken,
    ...(organization ? { "x-organization-id": organization } : {}),
  };
}
async function fixture(
  path,
  method = "GET",
  payload,
  organization,
  user = users[0],
) {
  const response = await apps[0].inject({
    url: "/api/v1" + path,
    method,
    remoteAddress: `10.0.0.${users.indexOf(user) + 1}`,
    headers: headers(user, organization),
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
async function workspace() {
  const organization = (
    await fixture("/organizations", "POST", {
      metamodel: "empty",
      name: "Diagnostic collaboration jetable",
    })
  ).id;
  organizations.push(organization);
  // Fixture administration only; no production identity or authorization bypass is installed.
  await admin.query(
    "INSERT INTO memberships(org_id,user_id,role) SELECT $1,unnest($2::uuid[]),'admin'",
    [organization, users.slice(1).map((u) => u.user.id)],
  );
  const catalog = (
    await fixture(
      "/catalogs",
      "POST",
      { name: "Diagnostic jetable" },
      organization,
    )
  ).id;
  const documents = [];
  for (const count of [0, 1000]) {
    const id = (
      await fixture(
        `/catalogs/${catalog}/processes`,
        "POST",
        { name: `Schéma ${count}` },
        organization,
      )
    ).id;
    if (count) {
      const snapshot = await fixture(
        `/processes/${id}/document`,
        "GET",
        undefined,
        organization,
      );
      const registry = createRegistryFromLibraries(bundledLibraries);
      const sample = addNode(snapshot.document, registry, "core:activity", {
        x: 0,
        y: 0,
      }).nodes[0];
      const document = {
        ...snapshot.document,
        nodes: Array.from({ length: count }, (_, i) => ({
          ...sample,
          id: randomUUID(),
          position: { x: i * 10, y: 0 },
        })),
      };
      const sessionId = (
        await fixture(
          `/processes/${id}/document/live/sessions`,
          "POST",
          {},
          organization,
        )
      ).sessionId;
      await fixture(
        `/processes/${id}/document/transactions`,
        "POST",
        {
          sessionId,
          locks: [],
          transaction: createTransaction(snapshot.document, document, {
            id: randomUUID(),
            baseRevision: 0,
          }),
        },
        organization,
      );
      await fixture(
        `/processes/${id}/document/live/${sessionId}`,
        "DELETE",
        undefined,
        organization,
      );
    }
    documents.push(id);
  }
  return { organization, documents };
}
function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * p) - 1] * 10) / 10;
}
async function scenario(name, count, documentIndex, moving, workspaces) {
  const peers = [],
    controllers = [],
    readers = [],
    loops = [];
  const sample = {
    transactions: 0,
    queries: 0,
    graphReads: 0,
    frames: 0,
    bytes: 0,
    updates: 0,
    errors: {},
    transactionMs: [],
    organizationLockMs: [],
    updateMs: [],
  };
  // Shared with the readers and writers below; set once the measurement ends.
  const run = { stopped: false };
  const failure = (status) => {
    sample.errors[status] = (sample.errors[status] ?? 0) + 1;
  };
  let seconds;
  try {
    for (let i = 0; i < count; i++) {
      const workspace = workspaces[i % workspaces.length],
        instance = i % 2;
      const id = workspace.documents[documentIndex],
        user = users[i];
      const sessionId = (
        await fixture(
          `/processes/${id}/document/live/sessions`,
          "POST",
          {},
          workspace.organization,
          user,
        )
      ).sessionId;
      peers.push({
        user,
        organization: workspace.organization,
        id,
        sessionId,
        instance,
        sequence: 0,
      });
    }
    for (const peer of peers) {
      const controller = new AbortController();
      controllers.push(controller);
      const url = `${apps[peer.instance].base}/api/v1/processes/${peer.id}/document/live/${peer.sessionId}`;
      const response = await fetch(url + `?after=${documentIndex ? 1 : 0}`, {
        headers: headers(peer.user, peer.organization),
        signal: controller.signal,
      });
      assert.equal(response.status, 200);
      readers.push(
        (async () => {
          const reader = response.body.getReader();
          let buffer = "";
          const decoder = new TextDecoder();
          try {
            while (!run.stopped) {
              const { value, done } = await reader.read();
              if (done) break;
              const text = decoder.decode(value, { stream: true });
              buffer += text;
              if (active === sample) sample.bytes += value.length;
              let end;
              while ((end = buffer.indexOf("\n\n")) >= 0) {
                const event = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                if (active === sample) {
                  if (event.startsWith("event: frame")) sample.frames++;
                  else if (event.startsWith("event: failure"))
                    failure(JSON.parse(event.split("data: ")[1]).code);
                }
              }
            }
          } catch (error) {
            if (!run.stopped) failure(error.name);
          } finally {
            await reader.cancel().catch(() => {});
          }
        })(),
      );
      loops.push(
        (async () => {
          while (!run.stopped) {
            const started = performance.now();
            try {
              const response = await fetch(url, {
                method: "POST",
                headers: {
                  ...headers(peer.user, peer.organization),
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  sequence: ++peer.sequence,
                  presence: {
                    selectedElementIds: [],
                    cursor: { x: peer.sequence, y: 0 },
                  },
                }),
                signal: controller.signal,
              });
              await response.arrayBuffer();
              if (active === sample) {
                sample.updates++;
                sample.updateMs.push(performance.now() - started);
                if (!response.ok) failure(response.status);
              }
            } catch (error) {
              if (!run.stopped && active === sample) failure(error.name);
            }
            await delay(
              Math.max(0, (moving ? 80 : 2000) - (performance.now() - started)),
            );
          }
        })(),
      );
    }
    await delay(1000);
    active = sample;
    const started = performance.now();
    await delay(4000);
    seconds = (performance.now() - started) / 1000;
  } finally {
    active = undefined;
    run.stopped = true;
    controllers.forEach((controller) => controller.abort());
    await Promise.allSettled([...readers, ...loops]);
  }
  for (const peer of peers)
    await fixture(
      `/processes/${peer.id}/document/live/${peer.sessionId}`,
      "DELETE",
      undefined,
      peer.organization,
      peer.user,
    );
  const row = {
    name,
    clients: count,
    nodes: documentIndex ? 1000 : 0,
    instances: 2,
    seconds: Math.round(seconds * 100) / 100,
    sqlPerSecond: null,
    transactionsPerSecond: null,
    graphReadsPerSecond: null,
    framesPerClientPerSecond:
      Math.round((sample.frames / count / seconds) * 100) / 100,
    updatesPerClientPerSecond:
      Math.round((sample.updates / count / seconds) * 100) / 100,
    outputKBPerSecond: Math.round(sample.bytes / seconds / 1000),
    updateP50Ms: percentile(sample.updateMs, 0.5),
    updateP95Ms: percentile(sample.updateMs, 0.95),
    organizationLockP95Ms: null,
    transactionP95Ms: null,
    errors: sample.errors,
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}
try {
  await Promise.all(databases.map((database) => database.ready()));
  for (const user of users)
    await fixture("/workspace", "GET", undefined, undefined, user);
  const first = await workspace(),
    second = await workspace();
  await Promise.all(
    apps.map((app) => app.listen({ host: "127.0.0.1", port: 0 })),
  );
  if (process.argv.includes("--smoke")) {
    await scenario("cursor-smoke", 2, 1, true, [first]);
  } else {
    for (const count of [1, 8, 32, 80])
      await scenario("idle", count, 1, false, [first]);
    for (const nodes of [0, 1])
      for (const count of [1, 8, 32])
        await scenario("cursor", count, nodes, true, [first]);
    await scenario("cursor-two-organizations", 32, 1, true, [first, second]);
  }
  if (process.env.BENCHMARK_OUTPUT)
    await writeFile(
      process.env.BENCHMARK_OUTPUT,
      JSON.stringify(
        {
          measuredAt: new Date().toISOString(),
          runtime: "scalengi-core-api Rust",
          clientNode: process.version,
          postgresImage: "18.6-alpine",
          limitations:
            "Two native Rust API processes; Node clients and identity fixture; local Docker database with 512 MiB limit; four-second samples; excludes real identity, WAN and rendering. SQL/lock metrics are unavailable. All clients share the real loopback IP and its server rate budget; no proxy headers are trusted.",
          rows,
        },
        null,
        2,
      ) + "\n",
    );
} finally {
  active = undefined;
  await Promise.allSettled(apps.map((app) => app.close()));
  await Promise.allSettled(databases.map((database) => database.close()));
  for (const table of [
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
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=ANY($1::uuid[])`,
      [organizations],
    );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
}
