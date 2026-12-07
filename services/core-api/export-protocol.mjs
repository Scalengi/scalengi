import { format } from "prettier";
import { bundledLibraries } from "@scalengi/modeling/libraries";
import {
  modelingLibraryFamilies,
  MODELING_PACKAGE_VERSION,
  MODELING_DOCUMENT_PACKAGE_VERSIONS,
} from "@scalengi/contracts";
import { publicJsonSchemas } from "@scalengi/contracts/protocol";
import { existsSync } from "node:fs";
import { writeFile, readFile } from "node:fs/promises";
const metadata = {
  catalogLibraryFamilies: modelingLibraryFamilies,
  packageVersion: MODELING_PACKAGE_VERSION,
  documentPackageVersions: MODELING_DOCUMENT_PACKAGE_VERSIONS,
  libraries: bundledLibraries.map(({ id, version }) => ({ id, version })),
  shapes: bundledLibraries.flatMap((l) =>
    l.shapes.map((s) => ({
      id: s.id,
      semanticType: s.semanticType ?? null,
      eventDefinition: s.eventDefinition ?? null,
      container: s.container ?? null,
      requiredParent: s.requiredParent ?? [],
      family: s.family ?? null,
      attachment: s.attachment ?? null,
      semanticRule: s.validateSemantics?.name ?? null,
      relations: s.relations ?? null,
    })),
  ),
  schemas: publicJsonSchemas(),
};
const outputs = [["./protocol/modeling.json", metadata]];
// The Telemetry extension is absent from the public tree (ADR 0031): export its schemas
// only where its sources are present.
if (existsSync(new URL("../extensions/telemetry/protocol", import.meta.url))) {
  const { telemetryJsonSchemas } =
    await import("@scalengi/telemetry-contracts/protocol");
  outputs.push([
    "../extensions/telemetry/protocol/schemas.json",
    telemetryJsonSchemas(),
  ]);
}
for (const [path, value] of outputs) {
  const output = await format(JSON.stringify(value), { parser: "json" });
  const target = new URL(path, import.meta.url);
  if (process.argv.includes("--check")) {
    if ((await readFile(target, "utf8")) !== output)
      throw new Error("Published protocol metadata has drifted: " + path);
  } else await writeFile(target, output);
}
