import ts from "typescript";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Feature owning a file of an edition-aware boundary, or null. */
function featureOf(file) {
  return file.match(/\/src\/features\/([^/]+)\//)?.[1] ?? null;
}
/**
 * Open core rule (ADR 0030): the core never reaches an extension. Extension
 * features, packages and contracts are reachable from extension features and
 * from the composition files only; extension entries (`extension`, `modeling`)
 * from the composition files only.
 */
export function checkEdition(specifier, importer, boundary) {
  const editions = boundary.editions;
  if (!editions || importer.includes("/tests/")) return null;
  const base = resolve(root, boundary.path);
  const composition = editions.composition.some(
    (file) => importer === resolve(base, file),
  );
  const owner = featureOf(importer);
  const fromExtension =
    owner !== null && editions.extensionFeatures.includes(owner);
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(importer), specifier);
    const feature = featureOf(target);
    const entry = editions.entries.some((name) =>
      target.endsWith(`/${name}.js`),
    );
    if (feature && editions.extensionFeatures.includes(feature)) {
      if (composition)
        return entry ? null : "Composition must import extension entries only";
      if (entry && feature !== owner)
        return "Extension entry imported outside composition";
      if (!fromExtension) return "Core import of an extension";
    }
    if (target.startsWith(resolve(base, "src/extensions/installed")))
      return "Composition imported directly; use its # entry";
    return null;
  }
  const external = specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier;
  if (
    (editions.extensionPackages.includes(external) ||
      editions.extensionContracts.includes(specifier)) &&
    !fromExtension
  )
    return "Core import of an extension package or contract";
  return null;
}
export function checkImport(specifier, importer, boundary) {
  if (typeof specifier !== "string") return "Computed import is forbidden";
  const edition = checkEdition(specifier, importer, boundary);
  if (edition) return edition;
  if (specifier.startsWith("#")) {
    const manifest = JSON.parse(
      readFileSync(resolve(root, boundary.path, "package.json"), "utf8"),
    );
    return Object.hasOwn(manifest.imports ?? {}, specifier)
      ? null
      : "Undeclared package import";
  }
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(importer), specifier);
    if (!target.startsWith(`${resolve(root, boundary.path)}/`))
      return "Cross-component relative import";
    const from = importer.match(/\/(?:modules|features)\/([^/]+)\//)?.[1];
    const to = target.match(/\/(?:modules|features)\/([^/]+)\//)?.[1];
    if (from && to && from !== to && !target.endsWith("/public.js"))
      return "Private cross-domain import";
    return null;
  }
  // A published package of the scope (such as @scalengi/modeling and its subpaths) is an
  // approved external dependency, not a workspace.
  const scoped = specifier.split("/").slice(0, 2).join("/");
  if (
    specifier.startsWith("@scalengi/") &&
    !(boundary.allowedExternal ?? []).includes(scoped)
  )
    return boundary.allowedWorkspaces.includes(specifier)
      ? null
      : "Private or forbidden workspace import";
  if (specifier.startsWith("node:"))
    return boundary.allowNode || importer.includes("/tests/")
      ? null
      : "Runtime dependency in pure core";
  const external = specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0];
  if (importer.includes("/tests/") && external === "vitest") return null;
  return (boundary.allowedExternal ?? []).includes(external)
    ? null
    : "External dependency outside approved boundary";
}
export function imports(source) {
  const tree = ts.createSourceFile(
    "source.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const result = [];
  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier
    )
      result.push(
        ts.isStringLiteral(node.moduleSpecifier)
          ? node.moduleSpecifier.text
          : null,
      );
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    )
      result.push(
        node.arguments[0] && ts.isStringLiteral(node.arguments[0])
          ? node.arguments[0].text
          : null,
      );
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    )
      result.push(node.argument.literal.text);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return result;
}
function files(path) {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const next = resolve(path, entry.name);
    return entry.isDirectory()
      ? files(next)
      : /\.(ts|tsx)$/.test(entry.name)
        ? [next]
        : [];
  });
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const boundaries = JSON.parse(
    readFileSync(resolve(root, "config/import-boundaries.json"), "utf8"),
  );
  const errors = [];
  for (const boundary of boundaries) {
    const manifest = JSON.parse(
      readFileSync(resolve(root, boundary.path, "package.json"), "utf8"),
    );
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      // Declared dependencies are checked for approval; editions govern each importing file.
      const error = checkImport(
        dependency,
        resolve(root, boundary.path, "src/public.ts"),
        { ...boundary, editions: undefined },
      );
      if (error)
        errors.push(
          `${boundary.path}: forbidden declared dependency ${dependency}`,
        );
    }
    for (const folder of boundary.folders ?? ["src", "tests"])
      for (const file of files(resolve(root, boundary.path, folder))) {
        for (const specifier of imports(readFileSync(file, "utf8"))) {
          const error = checkImport(specifier, file, boundary);
          if (error)
            errors.push(`${relative(root, file)}: ${error}: ${specifier}`);
        }
      }
  }
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else console.log("TypeScript import boundaries verified");
}
