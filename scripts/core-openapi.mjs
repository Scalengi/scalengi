import { readFileSync, writeFileSync } from "node:fs";
import { publicJsonSchemas } from "../packages/contracts/dist/protocol.js";
const schemas = publicJsonSchemas();
const paths = {};
const docs = JSON.parse(
  readFileSync(
    new URL("../services/core-api/protocol/route-docs.json", import.meta.url),
    "utf8",
  ),
);
const tagNames = new Set(docs.tags.map((tag) => tag.name));
const operationIds = new Set();
// Shared refusal responses: one definition per status, referenced by every route.
const refusals = {
  BadRequest: "Invalid request: body or parameters do not match the schema",
  Unauthorized: "Session missing, expired or revoked",
  Forbidden: "CSRF, Origin, membership, permission or module denied",
  NotFound: "Resource not found or not visible to the caller",
  Conflict: "Duplicate, stale version or resource still in use",
  SessionExpired:
    "Editor session expired; reconcile receipts before joining a new session",
  PayloadTooLarge: "Request body too large",
  RateLimited: "Rate limit exceeded; wait, then retry with backoff",
  Unavailable: "A dependency is unavailable",
};
const refused = (name) => ({ $ref: "#/components/responses/" + name });
function route(
  path,
  method,
  response,
  input,
  publicRoute = false,
  redirect = false,
  operation = "",
) {
  const doc = docs.operations[operation];
  if (
    !doc?.operationId ||
    !doc.summary ||
    !tagNames.has(doc.tag) ||
    operationIds.has(doc.operationId)
  )
    throw new Error(`Undocumented or duplicate operation: ${operation}`);
  operationIds.add(doc.operationId);
  if (!schemas[response] || (input && !schemas[input]))
    throw new Error(`Missing runtime schema: ${path}`);
  paths[path] ??= {};
  paths[path][method] = {
    operationId: doc.operationId,
    summary: doc.summary,
    ...(doc.description ? { description: doc.description } : {}),
    tags: [doc.tag],
    security: publicRoute ? [] : [{ session: [] }],
    ...(publicRoute
      ? {}
      : {
          parameters: [
            {
              name: "X-Organization-Id",
              in: "header",
              required:
                ![
                  "/api/v1/workspace",
                  "/api/v1/preferences",
                  "/api/v1/organizations",
                ].includes(path) &&
                !path.startsWith("/api/auth") &&
                !path.startsWith("/api/admin/"),
              schema: { type: "string", format: "uuid" },
            },
          ],
        }),
    ...(input
      ? {
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/" + input },
              },
            },
          },
        }
      : {}),
    responses: {
      200: {
        description: "Validated response",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/" + response },
          },
        },
      },
      ...(!publicRoute
        ? {
            400: refused("BadRequest"),
            401: refused("Unauthorized"),
            403: refused("Forbidden"),
            404: refused("NotFound"),
            409: refused("Conflict"),
            ...(input ? { 413: refused("PayloadTooLarge") } : {}),
            503: refused("Unavailable"),
          }
        : {}),
      429: refused("RateLimited"),
    },
  };
  if (redirect) {
    delete paths[path][method].responses[200];
    paths[path][method].responses[303] = {
      description:
        "Validated identity redirect; server session cookie may be renewed",
      headers: { Location: { schema: { type: "string", maxLength: 8192 } } },
    };
  }
  if (method !== "get") {
    paths[path][method].parameters ??= [];
  }
  if (!publicRoute && method !== "get")
    paths[path][method].parameters.push(
      {
        name: "X-CSRF-Token",
        in: "header",
        required: true,
        schema: { type: "string" },
      },
      {
        name: "Origin",
        in: "header",
        required: true,
        schema: { type: "string", format: "uri" },
      },
    );
  if (publicRoute && method !== "get")
    paths[path][method].parameters.push({
      name: "Origin",
      in: "header",
      required: true,
      schema: { type: "string", format: "uri" },
    });
}
const manifest = JSON.parse(
  readFileSync(
    new URL("../services/core-api/protocol/routes.json", import.meta.url),
    "utf8",
  ),
);
const endpoints = new Set();
const operations = new Set();
for (const entry of manifest) {
  const endpoint = entry.method + " " + entry.path;
  if (endpoints.has(endpoint) || operations.has(entry.operation))
    throw new Error("Duplicate route operation");
  endpoints.add(endpoint);
  operations.add(entry.operation);
  route(
    entry.path,
    entry.method,
    entry.response,
    entry.input,
    entry.public,
    entry.redirect,
    entry.operation,
  );
}
for (const operation of Object.keys(docs.operations))
  if (!operations.has(operation))
    throw new Error(`Documented operation without route: ${operation}`);
for (const [path, schemaName] of [
  ["/api/v1/catalogs/search", "listSearchInput"],
  ["/api/v1/inventories/{id}/objects", "listSearchInput"],
  ["/api/v1/processes/{id}/history", "listSearchInput"],
  ["/api/v1/processes/{id}/changes", "processChangesQueryInput"],
  ["/api/v1/members/search", "listSearchInput"],
  ["/api/v1/roles/search", "listSearchInput"],
  ["/api/v1/processes/{id}/document/elements", "modelingElementsQueryInput"],
  ["/api/v1/processes/{id}/document/commits", "modelingJournalQueryInput"],
  ["/api/v1/processes/{id}/document/live/{child}", "modelingJournalQueryInput"],
  ["/api/v1/catalogs/{id}/inventory-objects", "catalogInventoryObjectsInput"],
  ["/api/v1/processes/{id}/link-targets", "processLinkTargetsInput"],
  ["/api/v1/processes/{id}/link-scopes", "processLinkScopesInput"],
  ["/api/v1/audit-events", "auditEventsQueryInput"],
  ["/api/admin/security-events", "securityEventsQueryInput"],
]) {
  const schema = schemas[schemaName];
  paths[path].get.parameters.push(
    ...Object.entries(schema.properties).map(([name, field]) => ({
      name,
      in: "query",
      required: false,
      schema: field,
    })),
  );
}
paths["/api/v1/processes"].get.parameters.push(
  ...[
    "catalogId",
    "categoryId",
    "status",
    "search",
    "favorites",
    "mine",
    "modified",
    "page",
    "limit",
  ].map((name) => ({
    name,
    in: "query",
    required: false,
    schema:
      name === "page" || name === "limit"
        ? {
            type: "integer",
            minimum: 1,
            maximum: name === "limit" ? 50 : 10000,
          }
        : ["catalogId", "categoryId"].includes(name)
          ? { type: "string", format: "uuid" }
          : name === "status"
            ? {
                type: "string",
                enum: ["draft", "active", "review", "archived"],
              }
            : ["favorites", "mine", "modified"].includes(name)
              ? { type: "string", enum: ["true", "false"] }
              : { type: "string", maxLength: 120 },
  })),
);
paths["/api/auth/logout"].post.responses = {
  204: { description: "Session revoked" },
};
for (const [path, operations] of Object.entries(paths))
  for (const operation of Object.values(operations))
    for (const parameter of [...path.matchAll(/\{(.*?)\}/g)]) {
      operation.parameters ??= [];
      operation.parameters.push({
        name: parameter[1],
        in: "path",
        required: true,
        schema:
          parameter[1] === "token"
            ? { type: "string", pattern: "^[0-9a-f]{64}$" }
            : parameter[1] === "element"
              ? { type: "string", minLength: 1, maxLength: 120 }
              : { type: "string", format: "uuid" },
      });
    }
paths["/api/v1/processes/{id}/document/live/{child}"].get.responses[200] = {
  description:
    "Authenticated SSE stream. Each frame contains ordered commits and current authorized presence/leases. Reconnect with the last confirmed revision. Failure event terminates the stream.",
  content: { "text/event-stream": { schema: { type: "string" } } },
};
paths["/api/v1/processes/{id}/document/live/{child}"].get["x-sse-events"] = {
  frame: { $ref: "#/components/schemas/collaborationFrame" },
  failure: {
    type: "object",
    properties: { status: { type: "integer" }, code: { type: "string" } },
    required: ["status", "code"],
  },
};
for (const path of Object.keys(paths).filter((path) =>
  path.includes("/document/"),
))
  for (const operation of Object.values(paths[path]))
    operation.responses[410] = refused("SessionExpired");
const content =
  JSON.stringify(
    {
      openapi: "3.1.0",
      info: {
        title: "Scalengi API",
        version: readFileSync(
          new URL("../VERSION", import.meta.url),
          "utf8",
        ).trim(),
        description: readFileSync(
          new URL("../docs/contracts/api-overview.md", import.meta.url),
          "utf8",
        ).trim(),
      },
      servers: [{ url: "/", description: "This Scalengi instance" }],
      tags: docs.tags,
      components: {
        schemas,
        responses: Object.fromEntries(
          Object.entries(refusals).map(([name, description]) => [
            name,
            {
              description,
              headers: {
                "X-Request-Id": {
                  description: "Server-generated correlation id",
                  schema: { type: "string", format: "uuid" },
                },
                ...(name === "RateLimited"
                  ? {
                      "Retry-After": {
                        description: "Seconds to wait before retrying",
                        schema: { type: "integer", minimum: 1 },
                      },
                    }
                  : {}),
              },
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/apiError" },
                },
              },
            },
          ]),
        ),
        securitySchemes: {
          session: {
            type: "apiKey",
            in: "cookie",
            name: "scalengi_session",
            description:
              "__Host-scalengi_session with secure identity cookies in production",
          },
        },
      },
      paths,
    },
    null,
    2,
  ) + "\n";
const target = new URL("../docs/contracts/core-openapi.json", import.meta.url);
if (process.argv.includes("--write")) writeFileSync(target, content);
else if (readFileSync(target, "utf8") !== content) {
  console.error("OpenAPI drift: rebuild and regenerate with --write");
  process.exitCode = 1;
} else console.log("Platform OpenAPI matches runtime schemas");
