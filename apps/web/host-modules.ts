import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/**
 * Generates `/host/v1/*.js` (ADR 0031): static modules through which the interface of
 * an extension, loaded at run time, uses the React instance and the components of the
 * shell. Each file re-exports, name by name, a live module the shell registers in
 * `src/host/install.ts`.
 */
const require = createRequire(import.meta.url);
const GLOBAL = "__scalengiHostV1";

/** Value exports of the host contract: every `export { … } from` line of `v1.ts`. */
export function hostContractExports(): string[] {
  const source = readFileSync(
    fileURLToPath(new URL("./src/host/v1.ts", import.meta.url)),
    "utf8",
  );
  const names: string[] = [];
  for (const match of source.matchAll(/^export \{([^}]+)\} from /gm))
    for (const name of match[1]!.split(","))
      if (name.trim()) names.push(name.trim());
  if (names.some((name) => !/^[A-Za-z_$][\w$]*$/.test(name)))
    throw new Error("Host contract exports must be plain names");
  return names;
}

function module(key: string, names: readonly string[], withDefault: boolean) {
  const lines = [
    `const host = globalThis.${GLOBAL};`,
    `if (!host) throw new Error("The Scalengi host is not ready");`,
    `const source = host[${JSON.stringify(key)}];`,
    ...(withDefault ? ["export default source.default ?? source;"] : []),
    ...names
      .filter((name) => name !== "default")
      .map((name) => `export const ${name} = source.${name};`),
  ];
  return lines.join("\n") + "\n";
}

export function hostModuleSources(): Record<string, string> {
  const identifier = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name);
  return {
    "host/v1/react.js": module(
      "react",
      Object.keys(require("react") as object).filter(identifier),
      true,
    ),
    "host/v1/react-jsx-runtime.js": module(
      "react-jsx-runtime",
      Object.keys(require("react/jsx-runtime") as object).filter(identifier),
      false,
    ),
    "host/v1/scalengi.js": module("scalengi", hostContractExports(), false),
  };
}

export function hostModules(): Plugin {
  return {
    name: "scalengi-host-modules",
    generateBundle() {
      for (const [fileName, source] of Object.entries(hostModuleSources()))
        this.emitFile({ type: "asset", fileName, source });
    },
    // The development server serves the same files it would have built.
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const source =
          hostModuleSources()[(request.url ?? "").split("?")[0]!.slice(1)];
        if (!source) return next();
        response.setHeader("content-type", "text/javascript; charset=utf-8");
        response.end(source);
      });
    },
  };
}
