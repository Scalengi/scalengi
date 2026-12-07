// Keeps the public API complete: every call the web application makes must be a
// documented route, so anything a person can do in the interface can be done
// through the API. Also checks the generated OpenAPI document is self-consistent.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
const failures = [];

// Routes served by the Core, plus those of extensions whose sources are present.
const routes = read("services/core-api/protocol/routes.json").map(
  ({ method, path }) => ({ method, path }),
);
const extensions = join(root, "services/extensions");
if (existsSync(extensions))
  for (const id of readdirSync(extensions)) {
    const manifest = join(extensions, id, "protocol/manifest.json");
    if (existsSync(manifest))
      for (const { method, path } of JSON.parse(readFileSync(manifest, "utf8"))
        .routes ?? [])
        routes.push({ method, path });
  }
const patterns = routes.map(({ path }) => ({
  path,
  regex: new RegExp(
    "^" +
      path
        .split(/\{[^}]+\}/)
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^/]+") +
      "$",
  ),
}));

function files(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)
      ? [path]
      : [];
  });
}

// A literal or template string that starts with /api/. Interpolations become
// one path segment; a trailing interpolation glued to a segment is a query
// string or an optional suffix and is dropped.
const call = /["'`](\/api\/[^"'`\s]*)["'`]/g;
let calls = 0;
for (const file of files(join(root, "apps/web/src"))) {
  const source = readFileSync(file, "utf8");
  for (const [, raw] of source.matchAll(call)) {
    const path = raw
      .replace(/\$\{[^}]*\}(?=\/|$)/g, (match, offset) =>
        offset > 0 && raw[offset - 1] === "/" ? "x" : "",
      )
      .replace(/\$\{.*$/, "")
      .replace(/\?.*$/, "")
      .replace(/\/$/, "");
    if (!path || path === "/api" || path === "/api/v1") continue;
    calls += 1;
    if (!patterns.some(({ regex }) => regex.test(path)))
      failures.push(
        `${relative(root, file)}: web call ${raw} matches no documented route`,
      );
  }
}

// The generated document: unique operation ids, declared tags, resolvable refs.
const contract = read("docs/contracts/core-openapi.json");
const tags = new Set((contract.tags ?? []).map(({ name }) => name));
const ids = new Set();
let operations = 0;
for (const [path, methods] of Object.entries(contract.paths))
  for (const [method, operation] of Object.entries(methods)) {
    operations += 1;
    const label = `${method.toUpperCase()} ${path}`;
    if (!operation.operationId || ids.has(operation.operationId))
      failures.push(`${label}: missing or duplicate operationId`);
    ids.add(operation.operationId);
    if (!operation.summary) failures.push(`${label}: missing summary`);
    if (
      !operation.tags?.length ||
      !operation.tags.every((tag) => tags.has(tag))
    )
      failures.push(`${label}: missing or undeclared tag`);
    for (const [, name] of path.matchAll(/\{(.*?)\}/g))
      if (
        !operation.parameters?.some((p) => p.in === "path" && p.name === name)
      )
        failures.push(`${label}: path parameter ${name} not declared`);
    if (!operation.responses?.["429"] && !operation.responses?.["204"])
      failures.push(`${label}: rate limit response not documented`);
  }
const resolve = (pointer) =>
  pointer
    .replace(/^#\//, "")
    .split("/")
    .reduce(
      (node, key) => node?.[key.replace(/~1/g, "/").replace(/~0/g, "~")],
      contract,
    );
(function walk(node) {
  if (Array.isArray(node)) return node.forEach(walk);
  if (!node || typeof node !== "object") return;
  if (typeof node.$ref === "string" && node.$ref.startsWith("#/"))
    if (resolve(node.$ref) === undefined)
      failures.push(`Unresolved reference ${node.$ref}`);
  Object.values(node).forEach(walk);
})(contract);

if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `API coverage: ${calls} web calls match ${routes.length} routes; ${operations} documented operations`,
  );
