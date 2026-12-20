import postcss from "postcss";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const hostScope = "([data-scalengi-ui]) to ([data-scalengi-package])";
const privateName = /(?:\.(?:sd-|react-flow)[\w-]*|--sd-[\w-]*)/i;
const bodyProperties = new Set(["margin", "color", "background"]);
const rootProperties = new Set([
  "font-family",
  "font-size",
  "font-synthesis",
  "color-scheme",
]);

// The verbatim cloud and the metamodel map mount inside a package boundary, like the Modeling
// canvas: their own controls stay out of the host's element styles. Their stylesheet keeps its
// surface scope instead of the host scope, and reads the host's tokens (ADR 0034, backlog #19).
export const rendererSurfaces = new Map([
  ["styles/views.css", ".scalengi-views-surface"],
]);

/** A renderer stylesheet only styles inside its own surface. */
function rendererErrors(tree, surface) {
  const errors = [];
  const surfaceScope = `(${surface})`;
  const insideSurface = (node) => {
    for (let parent = node.parent; parent; parent = parent.parent)
      if (
        parent.type === "atrule" &&
        parent.name === "scope" &&
        parent.params === surfaceScope
      )
        return true;
    return false;
  };
  tree.walkAtRules((rule) => {
    if (rule.name === "scope" && rule.params !== surfaceScope)
      errors.push("Invalid renderer scope");
    if (!["scope", "media", "supports", "keyframes"].includes(rule.name))
      errors.push(`Unapproved at-rule: ${rule.name}`);
    if (rule.name === "keyframes" && !insideSurface(rule))
      errors.push("Unscoped renderer animation");
  });
  tree.walkRules((rule) => {
    if (rule.parent?.type === "atrule" && rule.parent.name === "keyframes")
      return;
    if (rule.selector === surface && rule.parent?.type === "root") return;
    if (!insideSurface(rule))
      errors.push(`Unscoped renderer rule: ${rule.selector}`);
  });
  tree.walkDecls((decl) => {
    if (/(?:\.sd-[\w-]*|--sd-[\w-]*)/i.test(`${decl.prop} ${decl.value}`))
      errors.push("Package-private theme token");
    if (decl.prop.startsWith("--") && /url\s*\(/i.test(decl.value))
      errors.push("URL in theme token");
  });
  return errors;
}

/** Analyze CSS syntax, including nested media/supports rules, without executing it. */
export function styleErrors(source, file = "styles.css") {
  const errors = [];
  let tree;
  try {
    tree = postcss.parse(source, { from: file });
  } catch {
    return ["Invalid CSS syntax"];
  }
  const surface = rendererSurfaces.get(file);
  if (surface) return rendererErrors(tree, surface);
  tree.walkAtRules((rule) => {
    if (rule.name === "scope" && rule.params !== hostScope)
      errors.push("Invalid host scope");
    if (
      rule.name === "import" &&
      (file !== "style.css" ||
        !/^"\.\/styles\/(tokens|layout|components|dashboard|catalog|inventory)\.css"$/.test(
          rule.params,
        ))
    )
      errors.push("Unapproved CSS import");
    if (["container", "keyframes"].includes(rule.name)) {
      let parent = rule.parent,
        scoped = false;
      while (parent) {
        if (
          parent.type === "atrule" &&
          parent.name === "scope" &&
          parent.params === hostScope
        )
          scoped = true;
        parent = parent.parent;
      }
      if (!scoped) errors.push("Unscoped host animation or container");
      if (
        rule.name === "keyframes" &&
        !/^scalengi-[a-z][a-z0-9-]*$/.test(rule.params)
      )
        errors.push("Animation must use the Scalengi namespace");
    }
    if (
      ![
        "scope",
        "media",
        "supports",
        "import",
        "container",
        "keyframes",
      ].includes(rule.name)
    )
      errors.push(`Unapproved at-rule: ${rule.name}`);
  });
  tree.walkRules((rule) => {
    if (privateName.test(rule.selector))
      errors.push("Package-private selector");
    let parent = rule.parent,
      scoped = false;
    while (parent) {
      if (
        parent.type === "atrule" &&
        parent.name === "scope" &&
        parent.params === hostScope
      )
        scoped = true;
      parent = parent.parent;
    }
    if (scoped) return;
    const tokenRoot =
      file === "styles/tokens.css" &&
      /^:root(?:\[data-(?:theme|color)="[a-z]+"\])*$/.test(rule.selector);
    const body = file === "styles/tokens.css" && rule.selector === "body";
    if (!tokenRoot && !body)
      errors.push(`Unscoped host rule: ${rule.selector}`);
    rule.walkDecls((decl) => {
      if (
        tokenRoot &&
        (decl.prop.startsWith("--") || rootProperties.has(decl.prop))
      )
        return;
      if (body && bodyProperties.has(decl.prop)) return;
      errors.push(`Unapproved global property: ${decl.prop}`);
    });
  });
  tree.walkDecls((decl) => {
    if (privateName.test(`${decl.prop} ${decl.value}`))
      errors.push("Package-private theme token");
    if (decl.prop.startsWith("--") && /url\s*\(/i.test(decl.value))
      errors.push("URL in theme token");
  });
  return errors;
}

// The interface of an extension is injected into the same page: its styles obey the
// same isolation as the host's (ADR 0012, ADR 0031). The public tree has no extension.
const styleRoots = [
  "apps/web/src",
  "services/extensions/telemetry/web/src",
].filter(
  (folder) => folder === "apps/web/src" || existsSync(resolve(root, folder)),
);
export function checkStyles() {
  function files(folder) {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = resolve(folder, entry.name);
      return entry.isDirectory()
        ? files(path)
        : entry.name.endsWith(".css")
          ? [path]
          : [];
    });
  }
  return styleRoots.flatMap((folder) => {
    const sourceRoot = resolve(root, folder);
    return files(sourceRoot).flatMap((file) =>
      styleErrors(readFileSync(file, "utf8"), relative(sourceRoot, file)).map(
        (error) => `${relative(root, file)}: ${error}`,
      ),
    );
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const errors = checkStyles();
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else console.log("Host CSS boundaries verified");
}
