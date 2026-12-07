import { expect, it } from "vitest";
import * as contract from "../src/host/v1.js";
import { hostContractExports, hostModuleSources } from "../host-modules.js";

it("publishes every value of the host contract, and nothing else, as a stable module", () => {
  const declared = hostContractExports().sort();
  expect(declared).toEqual(Object.keys(contract).sort());
  const source = hostModuleSources()["host/v1/scalengi.js"]!;
  for (const name of declared)
    expect(source).toContain(`export const ${name} = source.${name};`);
  expect(source.match(/^export /gm)).toHaveLength(declared.length);
});

it("re-exports the React of the shell instead of bundling another", () => {
  const sources = hostModuleSources();
  const react = sources["host/v1/react.js"]!;
  for (const name of ["useState", "useEffect", "createContext", "lazy"])
    expect(react).toContain(`export const ${name} = source.${name};`);
  expect(react).toContain("export default source.default ?? source;");
  expect(sources["host/v1/react-jsx-runtime.js"]).toContain(
    "export const jsx = source.jsx;",
  );
  // Plain re-exports only: no import, so nothing can pull a second copy in.
  for (const source of Object.values(sources))
    expect(source).not.toMatch(/\bimport\b/);
});
